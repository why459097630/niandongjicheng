import http from "node:http";
import { randomUUID } from "node:crypto";

const now = () => new Date().toISOString();
export const accounts = {
  alice: { id: "11111111-1111-4111-8111-111111111111", email: "alice@example.test" },
  bob: { id: "22222222-2222-4222-8222-222222222222", email: "bob@example.test" },
  admin: { id: "33333333-3333-4333-8333-333333333333", email: "admin@example.test" },
};
function user(account) {
  return { ...account, aud: "authenticated", role: "authenticated", email_confirmed_at: now(),
    app_metadata: { provider: "google", providers: ["google"] }, user_metadata: {} };
}
function reset() {
  return { tables: {}, cloud: {}, reservations: {}, renewals: {}, paypal: {}, objects: {}, calls: [], faults: {}, counter: 0 };
}
let state = reset();
const json = (res, status, data, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(data === undefined ? "" : JSON.stringify(data));
};
async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  try { return JSON.parse(raw); } catch { return raw; }
}
function fail(res, message = "fixture failure", status = 500) {
  return json(res, status, { message, error: message, error_description: message, code: "FIXTURE" });
}
function accountFromToken(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    return Object.values(accounts).find(a => a.id === payload.sub);
  } catch { return undefined; }
}
function table(cloud, name) {
  const tables = cloud ? state.cloud : state.tables;
  return tables[name] ||= [];
}
function matches(row, key, expression) {
  const dot = expression.indexOf(".");
  if (dot < 0) return true;
  const op = expression.slice(0, dot), value = expression.slice(dot + 1);
  const actual = row[key];
  if (op === "eq") return String(actual) === value;
  if (op === "neq") return String(actual) !== value;
  if (op === "is") return value === "null" ? actual == null : String(actual) === value;
  if (op === "not") {
    if (value === "is.null") return actual != null;
    if (value.startsWith("in.")) return !matches(row,key,"in." + value.slice(3));
    return true;
  }
  if (op === "in") return value.slice(1, -1).split(",").map(x => x.replace(/^"|"$/g, "")).includes(String(actual));
  if (op === "gte") return actual >= value;
  if (op === "gt") return actual > value;
  if (op === "lte") return actual <= value;
  if (op === "lt") return actual < value;
  return true;
}
function splitClauses(value) {
  const result = []; let depth = 0, start = 0;
  for (let i=0; i<value.length; i++) {
    if (value[i] === "(") depth++;
    if (value[i] === ")") depth--;
    if (value[i] === "," && depth === 0) { result.push(value.slice(start,i)); start=i+1; }
  }
  return [...result,value.slice(start)];
}
function clauseMatches(row, clause) {
  if (clause.startsWith("and(")) return splitClauses(clause.slice(4,-1)).every(x => clauseMatches(row,x));
  if (clause.startsWith("or(")) return splitClauses(clause.slice(3,-1)).some(x => clauseMatches(row,x));
  const dot = clause.indexOf(".");
  return dot < 0 || matches(row,clause.slice(0,dot),clause.slice(dot+1));
}
function filterRows(rows, params) {
  let result = rows.filter(row => [...params].every(([key, value]) => {
    if (key === "or") return splitClauses(value.slice(1,-1)).some(x => clauseMatches(row,x));
    if (key === "and") return splitClauses(value.slice(1,-1)).every(x => clauseMatches(row,x));
    return ["select", "order", "limit", "offset", "on_conflict"].includes(key) || matches(row, key, value);
  }));
  const order = params.get("order");
  if (order) {
    const clauses = order.split(",").map(x => x.split("."));
    result = [...result].sort((a,b) => {
      for (const [key, direction] of clauses) {
        if (a[key] < b[key]) return direction === "desc" ? 1 : -1;
        if (a[key] > b[key]) return direction === "desc" ? -1 : 1;
      }
      return 0;
    });
  }
  return result;
}
function rpc(cloud, name, args) {
  const nowIso = now();
  if (name === "ndjc_reserve_renew_checkout_v2" || name === "ndjc_reserve_renew_checkout_v3") {
    const orders = table(false, "web_stripe_orders");
    const matches = orders.filter(o => o.order_kind === "renew_cloud" && o.store_id === args.p_store_id);
    if (matches.some(o => o.paid_at && ["paid","processing","failed","manual_review_required","refund_pending"].includes(o.status)))
      return { decision: "busy" };
    if (args.p_payment_environment && matches.some(o => o.status === "checkout_created" && o.capture_attempted_at && o.payment_environment !== args.p_payment_environment)) return { decision: "busy" };
    const existing = matches.find(o => ["created","checkout_created"].includes(o.status) && (!args.p_payment_environment || !o.payment_environment || o.payment_environment === args.p_payment_environment));
    if (existing) {
      if (args.p_payment_environment && !existing.payment_environment && existing.status === "created") return { decision: "busy" };
      if (existing.user_id !== args.p_user_id || existing.renew_id !== args.p_renew_id ||
          existing.checkout_source !== args.p_source || existing.amount_total !== args.p_amount)
        return { decision: "busy" };
      return { decision: existing.status === "created" ? "create" : "reuse", order: existing };
    }
    const order = { id: randomUUID(), order_kind: "renew_cloud", user_id: args.p_user_id,
      store_id: args.p_store_id, renew_id: args.p_renew_id, status: "created",
      amount_subtotal: args.p_amount, amount_total: args.p_amount, currency: args.p_currency,
      price_id: args.p_price_id, checkout_source: args.p_source, merchant_name: args.p_merchant_name, payment_environment: args.p_payment_environment || null,
      payload_ciphertext: args.p_ciphertext, payload_iv: args.p_iv, payload_tag: args.p_tag,
      created_at: nowIso, updated_at: nowIso };
    orders.push(order); return { decision: "create", order };
  }
  if (name === "ndjc_claim_renew_capture") {
    const orders = table(false, "web_stripe_orders");
    const order = orders.find(o => o.id === args.p_order_id && o.store_id === args.p_store_id && o.status === "checkout_created");
    if (!order || orders.some(o => o.id !== order.id && o.order_kind === "renew_cloud" && o.store_id === args.p_store_id &&
        (["paid","processing","refund_pending"].includes(o.status) ||
        (["failed","manual_review_required"].includes(o.status) && o.paid_at) ||
        (o.status === "checkout_created" && o.capture_attempted_at)))) return false;
    order.capture_attempted_at ||= nowIso;
    order.next_capture_check_at = new Date(Date.now()+300000).toISOString(); return true;
  }
  if (name === "ndjc_claim_renew_refund_submit") {
    const order = table(false,"web_stripe_orders").find(o => o.id === args.p_order_id);
    if (!order || order.status !== "refund_pending" || order.provider_refund_id || order.stripe_refund_id ||
        Date.parse(order.refund_submit_lease_until || "") > Date.now() ||
        (!args.p_confirmed && (order.provider_refund_status === "review_required" ||
          Date.parse(order.refund_started_at || "") <= Date.now()-21600000))) return false;
    order.refund_submit_lease_until = new Date(Date.now()+90000).toISOString();
    order.refund_last_attempt_at = nowIso; return true;
  }
  if (name === "ndjc_reserve_renew_checkout") {
    const orders = table(false, "web_stripe_orders");
    if (orders.some(o => o.order_kind === "renew_cloud" && o.user_id === args.p_user_id &&
        o.store_id === args.p_store_id && Date.parse(o.created_at) >= Date.now() - 60000 &&
        ["created","checkout_created","paid","processing"].includes(o.status))) return null;
    const order = { id: randomUUID(), order_kind: "renew_cloud", user_id: args.p_user_id,
      store_id: args.p_store_id, renew_id: args.p_renew_id, status: "created",
      amount_subtotal: args.p_amount, amount_total: args.p_amount, currency: args.p_currency,
      price_id: args.p_price_id, checkout_source: args.p_source || null, merchant_name: args.p_merchant_name || null, payload_ciphertext: args.p_ciphertext, payload_iv: args.p_iv,
      payload_tag: args.p_tag, created_at: nowIso, updated_at: nowIso };
    orders.push(order); return order;
  }
  if (name === "allocate_store_id") return { store_id: "store_" + String(++state.counter).padStart(6, "0") };
  if (name === "ndjc_reserve_generation") {
    const count = Object.values(state.reservations).filter(x => x.user === args.p_user_id && !x.aborted).length;
    if (!args.p_unlimited && count + (args.p_existing_store_ids || []).length >= 3) return false;
    state.reservations[args.p_request_id] = { user: args.p_user_id };
    return true;
  }
  if (name === "ndjc_attach_generation") {
    state.reservations[args.p_request_id].store = args.p_store_id; return true;
  }
  if (name === "ndjc_activate_store") {
    const store = table(true, "stores").find(x => x.store_id === args.p_store_id);
    if (!store) throw Error("Store missing");
    Object.assign(store, { service_status: "active", is_write_allowed: true, service_start_at: nowIso,
      service_end_at: new Date(Date.now()+14*86400000).toISOString(), delete_at: new Date(Date.now()+28*86400000).toISOString() });
    if (state.reservations[args.p_request_id]) state.reservations[args.p_request_id].active = true;
    return true;
  }
  if (name === "ndjc_abort_generation") {
    if (state.reservations[args.p_request_id]) state.reservations[args.p_request_id].aborted = true;
    if (args.p_store_id) state.cloud.stores = table(true,"stores").filter(x => x.store_id !== args.p_store_id);
    return true;
  }
  if (name === "ndjc_finalize_firebase_allocation") {
    const allocation = table(false,"firebase_app_allocations").find(x => x.store_id === args.p_store_id);
    if (!allocation || allocation.allocation_status === "deleted") return null;
    const pool = table(false,"firebase_project_pool").find(x => x.project_id === allocation.firebase_project_id);
    if (!pool) throw Error("Firebase project pool missing");
    pool.active_count = Math.max(0,pool.active_count-1);
    pool.status = pool.active_count >= pool.app_limit ? "full" : "active";
    Object.assign(allocation,{ allocation_status:"deleted", released_at:nowIso, firebase_deleted_at:nowIso });
    return null;
  }
  if (name === "ndjc_claim_cleanup") {
    const stores = table(true,"stores");
    for (const store of stores) {
      if (store.service_status === "active" && Date.parse(store.service_end_at) <= Date.now()) {
        store.service_status = "read_only"; store.is_write_allowed = false;
      }
    }
    return stores.filter(s => s.service_status !== "deleted" && Date.parse(s.delete_at) <= Date.now() &&
      !table(true,"ndjc_renewal_holds").some(h => h.store_id === s.store_id))
      .slice(0,args.p_limit || 10).map(s => {
        if (!table(true,"ndjc_cleanup_claims").some(c => c.store_id === s.store_id))
          table(true,"ndjc_cleanup_claims").push({ store_id: s.store_id });
        return s.store_id;
      });
  }
  if (name === "ndjc_cleanup_objects") {
    if (!table(true,"ndjc_cleanup_claims").some(c => c.store_id === args.p_store_id)) return [];
    return table(true,"storage_objects").filter(o => o.object_name.startsWith(args.p_store_id + "/"));
  }
  if (name === "ndjc_finish_cleanup") {
    const store = table(true,"stores").find(s => s.store_id === args.p_store_id);
    if (!store || store.service_status === "deleted") return null;
    if (table(true,"storage_objects").some(o => o.object_name.startsWith(args.p_store_id + "/"))) throw Error("Storage cleanup is incomplete");
    store.service_status = "deleted"; store.is_write_allowed = false;
    state.cloud.ndjc_cleanup_claims = table(true,"ndjc_cleanup_claims").filter(c => c.store_id !== args.p_store_id);
    return null;
  }
  if (["ndjc_inc_dish_view_count","ndjc_inc_dish_click_count","ndjc_inc_announcement_view_count"].includes(name)) return true;
  if (name === "ndjc_begin_cloud_renewal") {
    const key = args.p_order_id;
    if (table(true,"ndjc_renewal_refund_guards").some(g => g.order_id === key)) throw Error("Renewal blocked");
    state.renewals[key] = { store: args.p_store_id };
    const holds = table(true,"ndjc_renewal_holds");
    if (!holds.some(h => h.order_id === key)) holds.push({ order_id: key, store_id: args.p_store_id, created_at: nowIso, paid_at: null });
    return true;
  }
  if (name === "ndjc_close_unpaid_renewal" || name === "ndjc_handle_renewal_payment_reversal") {
    const key = args.p_order_id, storeId = args.p_store_id;
    const receipts = table(true,"cloud_renewal_applications");
    const receipt = receipts.find(r => r.order_id === key);
    const holds = table(true,"ndjc_renewal_holds");
    if (receipt && receipt.store_id !== storeId) throw Error("Order mismatch");
    if (name === "ndjc_close_unpaid_renewal" && (receipt || holds.some(h => h.order_id === key && h.paid_at)))
      throw Error("Paid or applied renewal requires review");
    const guards = table(true,"ndjc_renewal_refund_guards");
    if (!guards.some(g => g.order_id === key)) guards.push({ order_id: key, store_id: storeId });
    state.cloud.ndjc_renewal_holds = holds.filter(h => h.order_id !== key);
    if (name === "ndjc_close_unpaid_renewal") return null;
    if (!receipt) return "blocked";
    if (receipt.reversed_at) return "reversed";
    if (!receipt.renewal_start_at || Date.parse(receipt.renewal_start_at) <= Date.now() ||
        receipts.some(r => r.store_id === storeId && r.order_id !== key && !r.reversed_at &&
          Date.parse(r.applied_at) >= Date.parse(receipt.applied_at))) return "review";
    const store = table(true,"stores").find(s => s.store_id === storeId);
    if (store?.service_end_at !== receipt.service_end_at) return "review";
    rpc(true,"ndjc_lock_renewal_refund",args);
    rpc(true,"ndjc_complete_renewal_refund",args);
    return "reversed";
  }
  if (name === "ndjc_record_renewal_payment") {
    if (!table(true,"cloud_renewal_applications").some(r => r.order_id === args.p_order_id)) {
      rpc(true,"ndjc_begin_cloud_renewal",args);
      const hold = table(true,"ndjc_renewal_holds").find(h => h.order_id === args.p_order_id);
      if (hold) hold.paid_at ||= args.p_paid_at;
    }
    return null;
  }
  if (name === "ndjc_prepare_renewal_refund" || name === "ndjc_finish_renewal_refund") return true;
  if (name === "ndjc_plan_renewal_refund") return {};
  if (name === "ndjc_lock_renewal_refund") {
    const key = args.p_order_id, storeId = args.p_store_id;
    const receipt = table(true, "cloud_renewal_applications").find(r => r.order_id === key);
    const locks = table(true, "ndjc_renewal_reversal_locks");
    if (receipt && receipt.store_id !== storeId) throw Error("Order mismatch");
    if (locks.some(l => l.store_id === storeId && l.order_id !== key)) throw Error("Another refund is in progress");
    if (receipt && !receipt.reversed_at && (!receipt.renewal_start_at || !receipt.previous_status))
      throw Error("Renewal requires review");
    const guards = table(true, "ndjc_renewal_refund_guards");
    if (!guards.some(g => g.order_id === key)) guards.push({ order_id: key, store_id: storeId });
    if (receipt && !receipt.reversed_at && !locks.some(l => l.order_id === key))
      locks.push({ order_id: key, store_id: storeId });
    return true;
  }
  if (name === "ndjc_complete_renewal_refund") {
    state.cloud.ndjc_renewal_holds = table(true, "ndjc_renewal_holds").filter(h =>
      h.order_id !== args.p_order_id || h.store_id !== args.p_store_id);
    const receipt = table(true, "cloud_renewal_applications").find(r => r.order_id === args.p_order_id);
    if (receipt && !receipt.reversed_at) {
      const store = table(true, "stores").find(s => s.store_id === args.p_store_id);
      if (!table(true, "ndjc_renewal_reversal_locks").some(l => l.order_id === args.p_order_id) ||
          store.service_end_at !== receipt.service_end_at) throw Error("Fixture renewal chain requires review");
      Object.assign(store, { service_end_at: receipt.previous_service_end_at, delete_at: receipt.previous_delete_at,
        service_status: receipt.previous_status, is_write_allowed: receipt.previous_write_allowed });
      receipt.reversed_at = nowIso;
    }
    state.cloud.ndjc_renewal_reversal_locks = table(true, "ndjc_renewal_reversal_locks").filter(l => l.order_id !== args.p_order_id);
    return true;
  }
  if (name === "apply_cloud_renewal") {
    const store = table(true,"stores").find(x => x.store_id === args.p_store_id);
    if (!store) throw Error("Store missing");
    const key = args.p_order_id;
    if (table(true,"ndjc_renewal_refund_guards").some(g => g.order_id === key)) throw Error("Renewal blocked for refund");
    if (!state.renewals[key]?.applied) {
      const days = Number(String(args.p_renew_id || "30d").replace("d","")) || 30;
      const start = new Date(Math.max(Date.now(), Date.parse(store.service_end_at) || 0)).toISOString();
      const previous = { previous_service_end_at: store.service_end_at, previous_delete_at: store.delete_at,
        previous_status: store.service_status, previous_write_allowed: store.is_write_allowed ?? true };
      store.service_end_at = new Date(Date.parse(start) + days*86400000).toISOString();
      store.delete_at = new Date(Date.parse(store.service_end_at) + 14*86400000).toISOString();
      table(true,"cloud_renewal_applications").push({ order_id: key, store_id: args.p_store_id,
        renew_id: args.p_renew_id, renewal_start_at: start, service_end_at: store.service_end_at, applied_at: nowIso, ...previous });
      store.service_status = "active";
      state.cloud.ndjc_renewal_holds = table(true,"ndjc_renewal_holds").filter(h => h.order_id !== key);
      state.renewals[key] = { ...state.renewals[key], applied: true };
    }
    return true;
  }
  if (name === "support_send_user_message" || name === "support_send_admin_message") {
    const convId = args.p_conversation_id;
    const conv = table(false,"support_conversations").find(x => x.id === convId);
    if (!conv) throw Error("Conversation missing");
    const role = name === "support_send_user_message" ? "user" : "admin";
    const msg = { id: randomUUID(), conversation_id: convId, sender_role: role, body: args.p_body || args.p_message, created_at: nowIso };
    table(false,"support_messages").push(msg);
    const settings = table(false,"support_auto_reply_settings").find(x => x.id === true);
    Object.assign(conv, { status: "open", last_message_preview: msg.body, last_message_at: nowIso,
      admin_unread_count: role === "user" ? (conv.admin_unread_count || 0)+1 : conv.admin_unread_count || 0,
      user_unread_count: role === "admin" ? (conv.user_unread_count || 0)+1 : 0,
      auto_reply_pending_message_id: role === "user" && settings?.enabled ? msg.id : null,
      auto_reply_pending_at: role === "user" && settings?.enabled
        ? new Date(Date.now() + (settings.delay_seconds || 0)*1000).toISOString() : null });

    return msg.id;
  }
  if (name === "support_process_auto_reply") {
    const conv = table(false,"support_conversations").find(x => x.id === args.p_conversation_id);
    const settings = table(false,"support_auto_reply_settings").find(x => x.id === true);
    if (!conv?.auto_reply_pending_message_id) return false;
    if (!settings?.enabled || conv.status !== "open") {
      conv.auto_reply_pending_message_id = null; conv.auto_reply_pending_at = null; return false;
    }
    if (Date.parse(conv.auto_reply_pending_at) > Date.now()) return false;
    const latest = table(false,"support_messages").filter(x => x.conversation_id === conv.id).at(-1);
    if (latest?.id !== conv.auto_reply_pending_message_id || latest.sender_role !== "user") return false;
    rpc(false,"support_send_admin_message",{ p_conversation_id: conv.id, p_body: settings.reply_text });
    conv.auto_reply_last_sent_for_message_id = latest.id;
    return true;
  }
  if (name === "support_admin_inbox") {
    const latest = new Map();
    const rows = [...table(false, "support_conversations")].sort((a,b) =>
      String(b.last_message_at).localeCompare(String(a.last_message_at)) || b.id.localeCompare(a.id));
    for (const row of rows) {
      const key = row.user_id ? "user:" + row.user_id : "guest:" + row.guest_session_id;
      if (!latest.has(key)) latest.set(key, row);
    }
    const all = [...latest.values()];
    const q = String(args.p_query || "").toLowerCase().trim();
    const filtered = all.filter(row =>
      (args.p_filter === "all" || (args.p_filter === "unread" && row.admin_unread_count > 0) ||
        (args.p_filter === "closed" && row.status === "closed")) &&
      (!q || [row.user_email, row.user_name, row.source_path, row.latest_source_path,
        row.last_message_preview, row.status].join(" ").toLowerCase().includes(q)));
    filtered.sort((a,b) => (b.admin_unread_count || 0) - (a.admin_unread_count || 0) ||
      String(b.last_message_at).localeCompare(String(a.last_message_at)) || b.id.localeCompare(a.id));
    return { total: filtered.length, conversations: filtered.slice(args.p_offset, args.p_offset + args.p_limit),
      stats: { total: all.length, open: all.filter(x => x.status === "open").length,
        closed: all.filter(x => x.status === "closed").length,
        unread: all.reduce((sum,x) => sum + (x.admin_unread_count || 0), 0),
        unreadConversations: all.filter(x => x.admin_unread_count > 0).length } };
  }
  if (name === "support_mark_read_through") {
    const conv = table(false, "support_conversations").find(x => x.id === args.p_conversation_id);
    const messages = table(false, "support_messages").filter(x => x.conversation_id === args.p_conversation_id);
    const target = messages.find(x => x.id === args.p_message_id);
    if (!conv || !target || !["admin", "user"].includes(args.p_reader)) throw Error("Invalid read receipt");
    const sender = args.p_reader === "admin" ? "user" : "admin";
    const field = args.p_reader === "admin" ? "read_by_admin_at" : "read_by_user_at";
    for (const msg of messages) {
      if (msg.sender_role === sender && !msg[field] &&
          (msg.created_at < target.created_at || (msg.created_at === target.created_at && msg.id <= target.id))) {
        msg[field] = nowIso;
      }
    }
    const unread = messages.filter(x => x.sender_role === sender && !x[field]).length;
    conv[args.p_reader + "_unread_count"] = unread;
    return unread;
  }
  if (name === "support_mark_user_read" || name === "support_mark_admin_read") {
    const conv = table(false,"support_conversations").find(x => x.id === args.p_conversation_id);
    if (conv) conv[name === "support_mark_user_read" ? "user_unread_count" : "admin_unread_count"] = 0;
    return true;
  }
  if (name === "admin_frontend_overview" || name === "admin_support_chat_overview") return {};
  if (name === "refresh_store_usage_stats") return true;
  throw Error("Unsupported fixture RPC " + name);
}
async function handler(req, res, cloud) {
  const url = new URL(req.url, "http://localhost");
  const path = decodeURIComponent(url.pathname);
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,PATCH,PUT,DELETE,HEAD,OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (path === "/__fixture/reset" && req.method === "POST") { state = reset(); return json(res,200,{ok:true}); }
  if (path === "/__fixture/state") return json(res,200,state);
  if (path === "/__fixture/seed" && req.method === "POST") {
    const data = await body(req);
    for (const [key,value] of Object.entries(data)) state[key] = value;
    return json(res,200,{ok:true});
  }
  if (path === "/__fixture/fault" && req.method === "POST") {
    const data = await body(req); state.faults[data.key] = data.count || 1; return json(res,200,{ok:true});
  }
  if (path.startsWith("/__github/")) {
    state.calls.push({ method: req.method, path });
    if (path.endsWith("/status.json")) {
      if (!state.github?.status) return fail(res, "Status not found", 404);
      return json(res, 200, { content: Buffer.from(JSON.stringify(state.github.status)).toString("base64"), encoding: "base64" });
    }
    if (path.endsWith("/artifacts")) return json(res, 200, { artifacts: state.github?.artifacts || [] });
    return fail(res, "GitHub fixture route not found", 404);
  }
  const fault = req.method + " " + path;
  const faultKey = Object.keys(state.faults).find(k => state.faults[k] > 0 &&
    (k === fault || (k.endsWith("*") && fault.startsWith(k.slice(0,-1)))));
  if (faultKey) { state.faults[faultKey]--; return fail(res); }
  if (path.startsWith("/storage/v1/object/")) {
    const key = path.replace("/storage/v1/object/public/", "").replace("/storage/v1/object/", "");
    if (req.method === "GET") {
      const object = state.objects[key];
      if (!object) return fail(res, "Object not found", 404);
      res.writeHead(200, { "content-type": object.type });
      return res.end(Buffer.from(object.bytes, "base64"));
    }
    if (req.method === "DELETE" && cloud) {
      const input = await body(req);
      const bucket = path.slice("/storage/v1/object/".length);
      state.cloud.storage_objects = table(true,"storage_objects").filter(o =>
        o.bucket_id !== bucket || !(input.prefixes || []).includes(o.object_name));
      return json(res,200,[]);
    }
    if (req.method === "POST" || req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      state.objects[key] = { type: req.headers["content-type"] || "application/octet-stream",
        bytes: Buffer.concat(chunks).toString("base64") };
      return json(res, 200, { Key: key });
    }
  }
  const input = ["POST","PATCH","PUT"].includes(req.method) ? await body(req) : null;
  state.calls.push({ cloud, method: req.method, path, query: url.search });
  if (path.startsWith("/__paypal/")) {
    const providerPath = path.slice("/__paypal".length);
    if (providerPath === "/v1/oauth2/token") return json(res,200,{ access_token: "fixture-token" });
    if (providerPath === "/v1/notifications/verify-webhook-signature")
      return json(res,200,{ verification_status: input.transmission_sig === "fixture-valid" ? "SUCCESS" : "FAILURE" });
    if (providerPath === "/v2/checkout/orders" && req.method === "POST") {
      const key = req.headers["paypal-request-id"];
      state.paypalRequests ||= {};
      if (key && state.paypalRequests[key]) return json(res,200,state.paypal[state.paypalRequests[key]]);
      const id = "PAYPAL-" + (Object.keys(state.paypal).length + 1);
      if (key) state.paypalRequests[key] = id;
      const order = { id, status: "CREATED", purchase_units: input.purchase_units,
        links: [{ rel: "approve", href: "https://paypal.example.test/approve?token=" + id }] };
      state.paypal[id] = order;
      return json(res,201,order);
    }
    const orderMatch = providerPath.match(/^\/v2\/checkout\/orders\/([^/]+)(\/capture)?$/);
    if (orderMatch) {
      const order = state.paypal[orderMatch[1]];
      if (!order) return fail(res,"Order not found",404);
      if (orderMatch[2] && req.method === "POST") {
        if (order.status !== "APPROVED") return fail(res,"Approval required",409);
        order.status = "COMPLETED";
        const unit = order.purchase_units[0];
        unit.payments = { captures: [{ id: "CAPTURE-" + order.id, status: "COMPLETED", amount: { ...unit.amount },
          create_time: now(), update_time: now() }] };
      }
      return json(res,200,order);
    }
    const captureMatch = providerPath.match(/^\/v2\/payments\/captures\/([^/]+)$/);
    if (captureMatch && req.method === "GET") {
      for (const order of Object.values(state.paypal)) {
        const capture = order.purchase_units?.flatMap(u => u.payments?.captures || []).find(c => c.id === captureMatch[1]);
        if (capture) return json(res,200,{ create_time: now(), update_time: now(), ...capture });
      }
      return fail(res,"Capture not found",404);
    }
    const refundMatch = providerPath.match(/^\/v2\/payments\/captures\/([^/]+)\/refund$/);
    if (refundMatch && req.method === "POST") {
      const order = Object.values(state.paypal).find(x => "CAPTURE-" + x.id === refundMatch[1]);
      if (!order) return fail(res,"Capture not found",404);
      state.refunds ||= {};
      const key = req.headers["paypal-request-id"];
      const refund = state.refunds[key] ||= { id: "REFUND-" + key, status: "COMPLETED", amount: order.purchase_units[0].amount };
      return json(res,201,refund);
    }
    const readRefund = providerPath.match(/^\/v2\/payments\/refunds\/REFUND-(.+)$/);
    if (readRefund && state.refunds?.[readRefund[1]]) return json(res,200,state.refunds[readRefund[1]]);
    return fail(res,"Unknown PayPal fixture path",404);
  }
  if (path === "/auth/v1/user") {
    const account = accountFromToken((req.headers.authorization || "").replace(/^Bearer /,""));
    return account ? json(res,200,user(account)) : fail(res,"Invalid session",401);
  }
  if (path === "/auth/v1/admin/users" && req.method === "POST") {
    const account = Object.values(accounts).find(x => x.email === input.email) ||
      { id: randomUUID(), email: input.email };
    return json(res,200,user(account));
  }
  if (path === "/auth/v1/token") {
    const account = input.auth_code
      ? accounts[input.auth_code.replace("fixture-", "")]
      : Object.values(accounts).find(x => x.email === input.email);
    return account ? json(res,200,{ access_token: tokenFor(account), refresh_token: "fixture", token_type: "bearer",
      expires_in: 3600, expires_at: Math.floor(Date.now()/1000)+3600, user: user(account) }) : fail(res,"Invalid credentials",400);
  }
  if (path === "/auth/v1/logout") return json(res,200,{});
  if (path.startsWith("/storage/v1/object/")) return json(res,200,{ Key: path });
  if (path.startsWith("/rest/v1/rpc/")) {
    try { return json(res,200,rpc(cloud,path.split("/").at(-1),input || {})); }
    catch (e) { return fail(res,e.message); }
  }
  if (path.startsWith("/rest/v1/")) {
    const name = path.split("/").at(-1);
    const rows = table(cloud,name);
    let selected = filterRows(rows,url.searchParams);
    if (req.method === "POST") {
      const list = Array.isArray(input) ? input : [input];
      selected = list.map(item => {
        const key = item.store_id || item.id;
        const existing = key && rows.find(r => (r.store_id || r.id) === key);
        if (existing && (req.headers.prefer || "").includes("resolution=merge-duplicates")) {
          Object.assign(existing,item); return existing;
        }
        const row = { id: randomUUID(), created_at: now(), updated_at: now(), ...item };
        rows.push(row); return row;
      });
    } else if (req.method === "PATCH") {
      selected.forEach(r => Object.assign(r,input));
    } else if (req.method === "DELETE") {
      const keep = rows.filter(r => !selected.includes(r));
      (cloud ? state.cloud : state.tables)[name] = keep;
    }
    const total = selected.length;
    const start = Number(url.searchParams.get("offset") || 0);
    const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : Infinity;
    const range = req.headers.range?.match(/^(\d+)-(\d+)/);
    const offset = range ? Number(range[1]) : start;
    const end = range ? Number(range[2])+1 : offset+limit;
    selected = selected.slice(offset,end);
    const headers = { "content-range": `${selected.length ? offset+"-"+(offset+selected.length-1) : "*"}/${total}` };
    if (req.method === "HEAD") return json(res,200,undefined,headers);
    if (req.method !== "GET" && !(req.headers.prefer || "").includes("return=representation")) return json(res,201,undefined,headers);
    if ((req.headers.accept || "").includes("vnd.pgrst.object")) {
      if (selected.length !== 1) return json(res,406,{ code:"PGRST116", message:"Expected one row", details:"The result contains " + selected.length + " rows" });
      return json(res,200,selected[0],headers);
    }
    return json(res,200,selected,headers);
  }
  return fail(res,"Unknown fixture path",404);
}
function tokenFor(account) {
  const enc = x => Buffer.from(JSON.stringify(x)).toString("base64url");
  return enc({ alg:"HS256",typ:"JWT" })+"."+enc({ sub:account.id,role:"authenticated",exp:Math.floor(Date.now()/1000)+3600 })+".fixture";
}
for (const [port, cloud] of [[54321,false],[54322,true]]) {
  http.createServer((req,res) => handler(req,res,cloud).catch(e => fail(res,e.message))).listen(port,"127.0.0.1");
}
