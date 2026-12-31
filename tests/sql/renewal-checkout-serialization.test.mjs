import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
after(async () => db.close());
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.web_stripe_orders (
    id uuid primary key default gen_random_uuid(), order_kind text, user_id uuid, store_id text,
    renew_id text, status text, amount_subtotal integer, amount_total integer, currency text, price_id text,
    payload_ciphertext text, payload_iv text, payload_tag text, checkout_source text, merchant_name text,
    stripe_session_id text, capture_attempted_at timestamptz, next_capture_check_at timestamptz,
    paid_at timestamptz, canceled_at timestamptz, created_at timestamptz default now()
  );
`);
await db.exec(await readFile(new URL("../../supabase/migrations/20261227093823_renewal_checkout_serialization.sql", import.meta.url), "utf8"));
await db.exec(await readFile(new URL("../../supabase/migrations/20261231134000_renewal_payment_environment.sql", import.meta.url), "utf8"));
const reserve = async (plan = "30d", source = "web", store = "s1") => {
  const r = await db.query("select public.ndjc_reserve_renew_checkout_v2($1,$2,$3,4900,'usd',$4,'c','i','t',$5,'Shop') as result",
    ["11111111-1111-4111-8111-111111111111", store, plan, "paypal:renew_cloud:" + plan, source]);
  return r.rows[0].result;
};
test("同一商户跨时间重复创建复用同单，切换套餐或来源先处理原单", async () => {
  const first = await reserve();
  assert.equal(first.decision, "create");
  await db.exec("update public.web_stripe_orders set status='checkout_created',stripe_session_id='pp',created_at=now()-interval '2 hours' where store_id='s1'");
  const second = await reserve();
  assert.equal(second.decision, "reuse");
  assert.equal(second.order.id, first.order.id);
  assert.equal((await reserve("90d")).decision, "busy");
  assert.equal((await reserve("30d", "pwa")).decision, "busy");
  assert.equal((await reserve("30d", "pwa", "s2")).decision, "create");
});
test("旧订单也不能同时发起捕获，已支付待处理时阻止新订单", async () => {
  const first = await reserve();
  const other = "22222222-2222-4222-8222-222222222222";
  await db.exec(`insert into public.web_stripe_orders(id,order_kind,user_id,store_id,renew_id,status)
    values ('${other}','renew_cloud','11111111-1111-4111-8111-111111111111','s1','30d','checkout_created')`);
  const claim = async id => (await db.query("select public.ndjc_claim_renew_capture($1,'s1') as ok", [id])).rows[0].ok;
  assert.equal(await claim(first.order.id), true);
  assert.equal(await claim(first.order.id), true);
  assert.equal(await claim(other), false);
  await db.exec("update public.web_stripe_orders set status='paid',paid_at=now() where store_id='s1' and capture_attempted_at is not null");
  assert.equal((await reserve()).decision, "busy");
});
test("拒绝无效报价且仅服务角色可调用", async () => {
  await assert.rejects(reserve("bad"), /Invalid renewal checkout/);
  const r = await db.query("select has_function_privilege('authenticated','public.ndjc_claim_renew_capture(uuid,text)','execute') as allowed");
  assert.equal(r.rows[0].allowed, false);
});

const reserveMode = async (store, mode, plan = "30d") => (await db.query(
  "select public.ndjc_reserve_renew_checkout_v3($1,$2,$3,4900,'usd',$4,'c','i','t','web','Shop',$5) as result",
  ["11111111-1111-4111-8111-111111111111", store, plan, "paypal:renew_cloud:" + plan, mode])).rows[0].result;
test("不同 PayPal 环境独立保留未支付订单，捕获仍全商家互斥", async () => {
  const sandbox = await reserveMode("mode-test","sandbox");
  assert.equal(sandbox.order.payment_environment,"sandbox");
  await db.query("update public.web_stripe_orders set status='checkout_created',stripe_session_id='sandbox-1' where id=$1",[sandbox.order.id]);
  const live = await reserveMode("mode-test","live");
  assert.notEqual(live.order.id,sandbox.order.id);
  assert.equal(live.order.payment_environment,"live");
  assert.equal((await reserveMode("mode-test","sandbox")).order.id,sandbox.order.id);
  await db.query("select public.ndjc_claim_renew_capture($1,'mode-test')",[sandbox.order.id]);
  assert.equal((await reserveMode("mode-test","live")).decision,"busy");
  await assert.rejects(reserveMode("invalid","unknown"),/Invalid renewal checkout/);
  const privilege = await db.query("select has_function_privilege('authenticated','public.ndjc_reserve_renew_checkout_v3(uuid,text,text,integer,text,text,text,text,text,text,text,text)','execute') as ok");
  assert.equal(privilege.rows[0].ok,false);
});
