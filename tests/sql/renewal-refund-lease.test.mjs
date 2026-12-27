import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
after(async () => db.close());
await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create table public.web_stripe_orders(id uuid primary key,order_kind text,status text,
   provider_refund_id text,stripe_refund_id text,refund_started_at timestamptz,provider_refund_status text);
 insert into public.web_stripe_orders values
 ('11111111-1111-4111-8111-111111111111','renew_cloud','refund_pending',null,null,now(),null);
`);
await db.exec(await readFile(new URL("../../supabase/migrations/20261227094724_renewal_refund_submission_lease.sql", import.meta.url), "utf8"));
const id = "11111111-1111-4111-8111-111111111111";
const claim = async confirmed => (await db.query("select public.ndjc_claim_renew_refund_submit($1,$2) as ok",[id,confirmed])).rows[0].ok;
test("自动提交获得租约，重复请求不能并发提交", async () => {
 assert.equal(await claim(false),true);
 assert.equal(await claim(false),false);
 assert.equal(await claim(true),false);
});
test("资源错误或超过重试期限后只能人工确认，已有退款不能再提交", async () => {
 await db.exec("update public.web_stripe_orders set refund_submit_lease_until=null,refund_last_attempt_at=now()-interval '3 minutes',provider_refund_status='review_required'");
 assert.equal(await claim(false),false);
 assert.equal(await claim(true),true);
 await db.exec("update public.web_stripe_orders set refund_submit_lease_until=null,refund_last_attempt_at=null,provider_refund_status=null,refund_started_at=now()-interval '7 hours'");
 assert.equal(await claim(false),false);
 await db.exec("update public.web_stripe_orders set provider_refund_id='refund'");
 assert.equal(await claim(true),false);
});
test("普通用户不可提交退款", async () => {
 const r=await db.query("select has_function_privilege('authenticated','public.ndjc_claim_renew_refund_submit(uuid,boolean)','execute') as allowed");
 assert.equal(r.rows[0].allowed,false);
});
