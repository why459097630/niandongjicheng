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
    payload_ciphertext text, payload_iv text, payload_tag text, created_at timestamptz default now()
  );
`);
await db.exec(await readFile(new URL("../../supabase/migrations/20261224163128_web_payment_checkout_reservation.sql", import.meta.url), "utf8"));
const sql = "select id from public.ndjc_reserve_renew_checkout('11111111-1111-4111-8111-111111111111','store_000001','30d',4900,'usd','paypal:renew_cloud:30d','cipher','iv','tag')";
test("同一商户一分钟内只预约一笔并保存报价", async () => {
  assert.equal((await db.query(sql)).rows.length, 1);
  assert.equal((await db.query(sql)).rows.length, 0);
  const { rows } = await db.query("select amount_total, currency, price_id from public.web_stripe_orders");
  assert.deepEqual(rows[0], { amount_total: 4900, currency: "usd", price_id: "paypal:renew_cloud:30d" });
});
test("无效报价被拒绝且预约函数仅服务角色可用", async () => {
  await assert.rejects(db.query(sql.replace("4900", "0")), /Invalid renewal checkout/);
  const { rows } = await db.query(`select
    has_function_privilege('authenticated','public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text)','execute') as user_can,
    has_function_privilege('service_role','public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text)','execute') as service_can`);
  assert.deepEqual(rows[0], { user_can: false, service_can: true });
});
