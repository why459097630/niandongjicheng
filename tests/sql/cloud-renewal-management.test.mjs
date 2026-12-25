import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
after(async () => db.close());
const read = path => readFile(new URL("../../supabase/" + path, import.meta.url), "utf8");
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.stores(store_id text primary key, service_status text, is_write_allowed boolean,
    service_end_at timestamptz, delete_at timestamptz, created_at timestamptz default now());
  create table public.cloud_renewal_applications(order_id text primary key, store_id text not null,
    renew_id text, service_end_at timestamptz, delete_at timestamptz, applied_at timestamptz default now());
  create table public.ndjc_renewal_holds(order_id text primary key, store_id text not null, paid_at timestamptz);
  create table public.ndjc_cleanup_claims(store_id text primary key);
  create table public.ndjc_generation_reservations(store_id text);
  create function public.sync_store_lifecycle() returns void language sql as 'select';
  insert into public.stores(store_id,service_status,is_write_allowed,service_end_at,delete_at)
    select id,'active',true,now()+interval '10 days',now()+interval '24 days'
    from unnest(array['a','b','c','d']) as id;
`);
await db.exec(await read("app-cloud-migrations/20261224061931_cloud_renewal_refund_guard.sql"));
await db.exec(await read("app-cloud-migrations/20261225035202_cloud_renewal_entitlement_control.sql"));
await db.exec(await read("app-cloud-migrations/20261225063414_renewal_unpaid_closure_and_reversal.sql"));

test("同一订单只发放一次，订单起止与原状态留存", async () => {
  await db.exec("select * from public.apply_cloud_renewal('o1','a','30d')");
  const first = (await db.query("select * from public.cloud_renewal_applications where order_id='o1'")).rows[0];
  await db.exec("select * from public.apply_cloud_renewal('o1','a','30d')");
  assert.deepEqual((await db.query("select * from public.cloud_renewal_applications where order_id='o1'")).rows[0], first);
  assert.equal(new Date(first.service_end_at) - new Date(first.renewal_start_at), 30 * 86400000);
  await assert.rejects(db.exec("select * from public.apply_cloud_renewal('o1','b','30d')"), /mismatch/);
});
test("已发放的未来套餐退款锁住发放并精确恢复原权益", async () => {
  const before = (await db.query("select * from public.cloud_renewal_applications where order_id='o1'")).rows[0];
  await db.exec("select public.ndjc_lock_renewal_refund('o1','a'); select public.ndjc_lock_renewal_refund('o1','a')");
  await assert.rejects(db.exec("select * from public.apply_cloud_renewal('o2','a','90d')"), /Refund verification/);
  await assert.rejects(db.exec("insert into public.ndjc_renewal_holds values ('o2','a',null)"), /blocked for refund/);
  await db.exec("select public.ndjc_complete_renewal_refund('o1','a'); select public.ndjc_lock_renewal_refund('o1','a'); select public.ndjc_complete_renewal_refund('o1','a')");
  const store = (await db.query("select * from public.stores where store_id='a'")).rows[0];
  assert.equal(new Date(store.service_end_at).getTime(), new Date(before.previous_service_end_at).getTime());
  await assert.rejects(db.exec("select * from public.apply_cloud_renewal('o1','a','30d')"), /reversed/);
  await db.exec("select * from public.apply_cloud_renewal('o2','a','90d')");
});
test("未发放退款阻止原订单补发但不影响其他订单", async () => {
  await db.exec("insert into public.ndjc_renewal_holds values ('o3','b',null); select public.ndjc_lock_renewal_refund('o3','b')");
  await assert.rejects(db.exec("select * from public.apply_cloud_renewal('o3','b','30d')"), /blocked for refund/);
  await db.exec("select public.ndjc_complete_renewal_refund('o3','b')");
  await db.exec("select * from public.apply_cloud_renewal('o4','b','30d')");
});
test("后续已发放或历史无快照时拒绝自动撤销", async () => {
  await db.exec("select * from public.apply_cloud_renewal('o5','c','30d'); select * from public.apply_cloud_renewal('o6','c','30d')");
  await assert.rejects(db.exec("select public.ndjc_lock_renewal_refund('o5','c')"), /manual review/);
  await db.exec("insert into public.cloud_renewal_applications(order_id,store_id,renew_id) values ('old','d','30d')");
  await assert.rejects(db.exec("select public.ndjc_lock_renewal_refund('old','d')"), /manual review/);
});
test("权益控制函数仅服务角色可执行", async () => {
  const { rows } = await db.query(`select
    has_function_privilege('authenticated','public.ndjc_lock_renewal_refund(text,text)','execute') as user_can,
    has_function_privilege('service_role','public.ndjc_complete_renewal_refund(text,text)','execute') as service_can`);
  assert.deepEqual(rows[0], { user_can: false, service_can: true });
});

test("Web 订单来源、报价与优先级由数据库保留", async () => {
  await db.exec(`create table public.web_stripe_orders(
    id uuid primary key default gen_random_uuid(), order_kind text, user_id uuid, store_id text,
    renew_id text, status text, amount_subtotal integer, amount_total integer, currency text, price_id text,
    payload_ciphertext text, payload_iv text, payload_tag text, created_at timestamptz default now(),
    paid_at timestamptz, stripe_session_id text, stripe_payment_intent_id text
  )`);
  await db.exec(await read("migrations/20261224163128_web_payment_checkout_reservation.sql"));
  await db.exec(await read("migrations/20261225035211_cloud_renewal_order_management.sql"));
  const sql = "select * from public.ndjc_reserve_renew_checkout('11111111-1111-4111-8111-111111111111','store_1','30d',4900,'usd','paypal:renew_cloud:30d','c','i','t','pwa','Shop')";
  const order = (await db.query(sql)).rows[0];
  assert.equal(order.checkout_source, "pwa"); assert.equal(order.merchant_name, "Shop");
  assert.equal((await db.query(sql)).rows.length, 0);
  await assert.rejects(db.query(sql.replace("'pwa'", "'invalid'")), /Invalid source/);
  await db.exec("update public.web_stripe_orders set status='manual_review_required'");
  assert.equal((await db.query("select admin_priority from public.web_stripe_orders")).rows[0].admin_priority, 0);
  const permissions = (await db.query(`select has_function_privilege('authenticated',
    'public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text,text,text)','execute') as allowed`)).rows[0];
  assert.equal(permissions.allowed, false);
});

test("未扣款关闭只释放原订单且永久阻止补发", async () => {
  await db.exec("insert into public.ndjc_renewal_holds(order_id,store_id) values ('unpaid','b')");
  await db.exec("select public.ndjc_close_unpaid_renewal('unpaid','b'); select public.ndjc_close_unpaid_renewal('unpaid','b')");
  await assert.rejects(db.exec("select * from public.apply_cloud_renewal('unpaid','b','30d')"), /blocked for refund/);
  await assert.rejects(db.exec("insert into public.ndjc_renewal_holds(order_id,store_id) values ('unpaid','b')"), /blocked for refund/);
  await db.exec("insert into public.ndjc_renewal_holds(order_id,store_id,paid_at) values ('paid-hold','b',now())");
  await assert.rejects(db.exec("select public.ndjc_close_unpaid_renewal('paid-hold','b')"), /requires review/);
  await assert.rejects(db.exec("select public.ndjc_close_unpaid_renewal('o2','a')"), /requires review/);
});
test("撤销阻止未发放订单，安全撤销未来权益，已使用权益进入人工核对", async () => {
  const state = async (id, store) => (await db.query("select public.ndjc_handle_renewal_payment_reversal($1,$2) as state", [id,store])).rows[0].state;
  await db.exec("insert into public.ndjc_renewal_holds(order_id,store_id) values ('rev-missing','b')");
  assert.equal(await state("rev-missing","b"), "blocked");
  assert.equal(await state("rev-missing","b"), "blocked");
  await assert.rejects(db.exec("select * from public.apply_cloud_renewal('rev-missing','b','30d')"), /blocked for refund/);
  await db.exec("select * from public.apply_cloud_renewal('rev-future','d','30d')");
  assert.equal(await state("rev-future","d"), "reversed");
  assert.equal(await state("rev-future","d"), "reversed");
  await db.exec("insert into public.cloud_renewal_applications(order_id,store_id,renew_id) values ('rev-legacy','b','30d')");
  assert.equal(await state("rev-legacy","b"), "review");
  assert.equal(await state("rev-legacy","b"), "review");
  await assert.rejects(db.exec("select public.ndjc_handle_renewal_payment_reversal('rev-legacy','a')"), /mismatch/);
  await db.exec("set role authenticated");
  await assert.rejects(state("x","a"), /permission denied/);
  await db.exec("reset role");
});
test("Web 撤销状态不可回退或清除证据", async () => {
  await db.exec(await read("migrations/20261225063405_renewal_payment_reversal_states.sql"));
  await db.exec("update public.web_stripe_orders set status='payment_reversed', payment_reversed_at=now(), provider_reversal_event_id='event'");
  await assert.rejects(db.exec("update public.web_stripe_orders set status='paid'"), /terminal/);
  await assert.rejects(db.exec("update public.web_stripe_orders set provider_reversal_event_id=null"), /terminal/);
});
