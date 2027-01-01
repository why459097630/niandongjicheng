import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
after(async () => db.close());
const read = path => readFile(new URL("../../supabase/app-cloud-migrations/" + path, import.meta.url), "utf8");
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.stores(store_id text primary key,service_status text,is_write_allowed boolean,
    service_end_at timestamptz,delete_at timestamptz,created_at timestamptz default now());
  create table public.cloud_renewal_applications(order_id text primary key,store_id text not null,
    renew_id text,service_end_at timestamptz,delete_at timestamptz,applied_at timestamptz default now());
  create table public.ndjc_renewal_holds(order_id text primary key,store_id text not null,paid_at timestamptz);
  create table public.ndjc_cleanup_claims(store_id text primary key);
  create table public.ndjc_generation_reservations(store_id text);
  create function public.sync_store_lifecycle() returns void language sql as 'select';
  insert into public.stores(store_id,service_status,is_write_allowed,service_end_at,delete_at)
    select id,'active',true,now()+interval '10 days',now()+interval '24 days'
    from unnest(array['a','b','c','d','e']) as id;
`);
for (const file of ["20261224061931_cloud_renewal_refund_guard.sql",
  "20261225035202_cloud_renewal_entitlement_control.sql",
  "20261225063414_renewal_unpaid_closure_and_reversal.sql",
  "20261227094307_renewal_payment_time.sql",
  "20270101153137_renewal_refund_entitlement_rebase.sql"]) await db.exec(await read(file));
const row = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const receipt = id => row("select * from public.cloud_renewal_applications where order_id=$1",[id]);
const store = id => row("select * from public.stores where store_id=$1",[id]);
const ms = t => new Date(t).getTime();
const apply = (id, sid, pack) => db.query("select * from public.apply_cloud_renewal($1,$2,$3)",[id,sid,pack]);
const lock = (id,sid) => db.query("select public.ndjc_lock_renewal_refund($1,$2)",[id,sid]);
const finish = (id,sid) => db.query("select public.ndjc_complete_renewal_refund($1,$2)",[id,sid]);

test("单笔退款确认前不改变权益，确认后恢复，重复调用不重复扣减", async () => {
  const before = await store("a");
  await apply("a1","a","30d");
  const paid = await store("a");
  await lock("a1","a");
  assert.equal(ms((await store("a")).service_end_at),ms(paid.service_end_at));
  await assert.rejects(apply("a2","a","90d"),/Refund verification/);
  await finish("a1","a"); await finish("a1","a");
  assert.equal(ms((await store("a")).service_end_at),ms(before.service_end_at));
  assert.ok((await receipt("a1")).reversed_at);
  await assert.rejects(apply("a1","a","30d"),/reversed/);
});
test("撤销前一订单后保留后续套餐并更新快照", async () => {
  const before = await store("b");
  await apply("b1","b","30d"); await apply("b2","b","90d"); await apply("b3","b","180d");
  await lock("b1","b"); await finish("b1","b");
  assert.equal(ms((await store("b")).service_end_at),ms(before.service_end_at)+270*86400000);
  assert.equal((await receipt("b2")).rebase_history.length,1);
  assert.equal((await receipt("b3")).rebase_history.length,1);
  assert.equal((await receipt("b2")).reversed_at,null);
  await lock("b2","b"); await finish("b2","b");
  assert.equal(ms((await store("b")).service_end_at),ms(before.service_end_at)+180*86400000);
});
test("未发放订单只阻止本单重试", async () => {
  await db.exec("insert into public.ndjc_renewal_holds values ('c1','c',now())");
  const before = await store("c");
  await lock("c1","c");
  await assert.rejects(apply("c1","c","30d"),/blocked for refund/);
  await finish("c1","c");
  assert.equal(ms((await store("c")).service_end_at),ms(before.service_end_at));
  await apply("c2","c","30d");
});
test("历史链条不完整和清理冲突时不改变权益", async () => {
  await db.exec("insert into public.cloud_renewal_applications(order_id,store_id,renew_id) values ('legacy','d','30d')");
  await assert.rejects(lock("legacy","d"),/review/);
  await apply("e1","e","30d");
  await db.exec("insert into public.ndjc_cleanup_claims values ('e')");
  await assert.rejects(lock("e1","e"),/review/);
  assert.equal((await receipt("e1")).reversed_at,null);
});
test("只能由服务角色执行", async () => {
  const r = await row(`select has_function_privilege('authenticated','public.ndjc_plan_renewal_refund(text,text)','execute') as user_can,
    has_function_privilege('service_role','public.ndjc_complete_renewal_refund(text,text)','execute') as service_can`);
  assert.deepEqual(r,{user_can:false,service_can:true});
});

test("已开始的套餐撤销后恢复到期只读状态", async () => {
  await db.exec(`insert into public.stores values
    ('f','read_only',false,now()-interval '10 days',now()+interval '4 days',now());
    insert into public.ndjc_renewal_holds values ('f1','f',now()-interval '5 days')`);
  const before = await store("f");
  await apply("f1","f","30d");
  await lock("f1","f"); await finish("f1","f");
  const after = await store("f");
  assert.equal(ms(after.service_end_at),ms(before.service_end_at));
  assert.equal(after.service_status,"read_only");
  assert.equal(after.is_write_allowed,false);
});

test("历史后续订单缺少可推导的支付时间时保持原权益", async () => {
  await db.exec(`insert into public.stores values
    ('g','read_only',false,now()-interval '10 days',now()+interval '4 days',now())`);
  await apply("g1","g","30d"); await apply("g2","g","90d");
  await db.exec("update public.cloud_renewal_applications set effective_at=null where order_id='g2'");
  const before = await store("g");
  await assert.rejects(lock("g1","g"),/Legacy renewal time/);
  assert.equal(ms((await store("g")).service_end_at),ms(before.service_end_at));
  assert.equal((await receipt("g1")).reversed_at,null);
});
