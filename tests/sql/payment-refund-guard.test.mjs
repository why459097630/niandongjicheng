import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
after(async () => db.close());
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.stores(store_id text primary key);
  create table public.cloud_renewal_applications(order_id text primary key, store_id text not null);
  create table public.ndjc_renewal_holds(order_id text primary key, store_id text not null);
  insert into public.stores values ('store_000001'), ('store_000002');
`);
const migration = await readFile(new URL("../../supabase/app-cloud-migrations/20261224061931_cloud_renewal_refund_guard.sql", import.meta.url), "utf8");
await db.exec(migration);

test("退款保护阻止同一订单继续发放并释放占用", async () => {
  await db.exec("insert into public.ndjc_renewal_holds values ('order1','store_000001')");
  await db.exec("select public.ndjc_prepare_renewal_refund('order1','store_000001')");
  await db.exec("select public.ndjc_prepare_renewal_refund('order1','store_000001')");
  await assert.rejects(db.exec("insert into public.cloud_renewal_applications values ('order1','store_000001')"), /blocked for refund/);
  await db.exec("select public.ndjc_finish_renewal_refund('order1','store_000001')");
  assert.equal((await db.query("select count(*)::int as n from public.ndjc_renewal_holds where order_id='order1'")).rows[0].n, 0);
  await assert.rejects(db.exec("insert into public.ndjc_renewal_holds values ('order1','store_000001')"), /blocked for refund/);
});

test("已发放订单不能进入退款，其他订单不受影响", async () => {
  await db.exec("insert into public.cloud_renewal_applications values ('order2','store_000002')");
  await assert.rejects(db.exec("select public.ndjc_prepare_renewal_refund('order2','store_000002')"), /already applied/);
  await db.exec("insert into public.cloud_renewal_applications values ('order3','store_000001')");
  await assert.rejects(db.exec("select public.ndjc_finish_renewal_refund('missing','store_000001')"), /guard missing/);
});

test("退款函数仅授予服务角色", async () => {
  const { rows } = await db.query(`select
    has_function_privilege('authenticated','public.ndjc_prepare_renewal_refund(text,text)','execute') as user_can,
    has_function_privilege('service_role','public.ndjc_prepare_renewal_refund(text,text)','execute') as service_can`);
  assert.equal(rows[0].user_can, false);
  assert.equal(rows[0].service_can, true);
});
