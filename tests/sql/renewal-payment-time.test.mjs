import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
after(async () => db.close());
await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create table public.stores(store_id text primary key);
 create table public.cloud_renewal_applications(order_id text primary key,store_id text);
 create table public.ndjc_renewal_holds(order_id text primary key,store_id text,paid_at timestamptz);
 create function public.ndjc_begin_cloud_renewal(p_order_id text,p_store_id text)
 returns void language plpgsql as $$ begin
   insert into public.ndjc_renewal_holds values(p_order_id,p_store_id,null) on conflict do nothing;
 end $$;
 insert into public.stores values ('a'),('b');
`);
await db.exec(await readFile(new URL("../../supabase/app-cloud-migrations/20261227094307_renewal_payment_time.sql", import.meta.url), "utf8"));
test("回调先到也保存实际支付时间，重复调用不改变时间", async () => {
 await db.exec("select public.ndjc_record_renewal_payment('o','a','2026-12-01T00:00:00Z'); select public.ndjc_record_renewal_payment('o','a','2026-12-02T00:00:00Z')");
 const r = (await db.query("select paid_at from public.ndjc_renewal_holds where order_id='o'")).rows[0];
 assert.equal(new Date(r.paid_at).toISOString(), "2026-12-01T00:00:00.000Z");
 await assert.rejects(db.exec("select public.ndjc_record_renewal_payment('o','b','2026-12-01T00:00:00Z')"), /mismatch/);
});
test("拒绝未来时间并核对已发放订单归属", async () => {
 await assert.rejects(db.exec("select public.ndjc_record_renewal_payment('f','a',now()+interval '1 day')"), /Invalid payment evidence/);
 await db.exec("insert into public.cloud_renewal_applications values('applied','a'); select public.ndjc_record_renewal_payment('applied','a',now())");
 await assert.rejects(db.exec("select public.ndjc_record_renewal_payment('applied','b',now())"), /mismatch/);
 const r = (await db.query("select has_function_privilege('authenticated','public.ndjc_record_renewal_payment(text,text,timestamptz)','execute') as allowed")).rows[0];
 assert.equal(r.allowed, false);
});
