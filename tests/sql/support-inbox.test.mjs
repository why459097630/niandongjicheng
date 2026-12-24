import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
after(() => db.close());
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.support_conversations(
    id uuid primary key, guest_session_id text not null, user_id uuid,
    user_email text, user_name text, source_path text, latest_source_path text, status text,
    last_message_preview text, last_message_at timestamptz, admin_unread_count int,
    user_unread_count int, created_at timestamptz default now(), updated_at timestamptz default now()
  );
  create table public.support_messages(
    id uuid primary key, conversation_id uuid, sender_role text, created_at timestamptz,
    read_by_admin_at timestamptz, read_by_user_at timestamptz
  );
`);
await db.exec(await readFile(new URL("../../supabase/migrations/20261224141405_support_inbox_and_read_receipts.sql", import.meta.url), "utf8"));

test("收件箱跨页搜索、未读优先与身份去重", async () => {
  await db.exec(`
    insert into public.support_conversations(id,guest_session_id,user_id,user_name,status,last_message_at,admin_unread_count,user_unread_count)
    select ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'guest-'||n, null,
      'Visitor '||n, 'open', '2026-01-01'::timestamptz + n * interval '1 minute',
      case when n=1 then 2 else 0 end, 0 from generate_series(1,125) n;
    insert into public.support_conversations(id,guest_session_id,user_id,user_name,status,last_message_at,admin_unread_count,user_unread_count)
    values ('00000000-0000-4000-8000-000000000200','old','11111111-1111-4111-8111-111111111111','Old','closed','2025-01-01',0,0),
      ('00000000-0000-4000-8000-000000000201','new','11111111-1111-4111-8111-111111111111','New','open','2026-02-01',0,0);
  `);
  const inbox = async (q, filter, offset, limit) => (await db.query(
    "select public.support_admin_inbox($1,$2,$3,$4) as data", [q,filter,offset,limit])).rows[0].data;
  const first = await inbox("", "all", 0, 20);
  assert.equal(first.total, 126);
  assert.equal(first.conversations[0].guest_session_id, "guest-1");
  assert.equal(first.stats.unread, 2);
  assert.equal((await inbox("Visitor 125", "all", 0, 20)).total, 1);
  assert.equal((await inbox("", "unread", 0, 20)).total, 1);
  assert.equal((await inbox("", "closed", 0, 20)).total, 0);
  assert.notEqual((await inbox("", "all", 20, 20)).conversations[0].id, first.conversations[0].id);
  await db.exec("update public.support_conversations set source_path='/original-page', latest_source_path='/latest-page' where guest_session_id='guest-125'");
  assert.equal((await inbox("/original-page", "all", 0, 20)).conversations[0].guest_session_id, "guest-125");
});

test("已读只覆盖已返回的消息，后到消息仍未读", async () => {
  const conversation = "00000000-0000-4000-8000-000000000001";
  const first = "10000000-0000-4000-8000-000000000001";
  await db.query(`insert into public.support_messages values
    ($1,$2,'user','2026-01-01',null,null),
    ('10000000-0000-4000-8000-000000000002',$2,'user','2026-01-02',null,null),
    ('10000000-0000-4000-8000-000000000003',$2,'admin','2026-01-03',null,null)`, [first,conversation]);
  assert.equal((await db.query("select public.support_mark_read_through($1,$2,'admin') as n", [conversation,first])).rows[0].n, 1);
  assert.equal((await db.query("select public.support_mark_read_through($1,'10000000-0000-4000-8000-000000000003','user') as n", [conversation])).rows[0].n, 0);
  await assert.rejects(db.query("select public.support_mark_read_through($1,'10000000-0000-4000-8000-000000000003','wrong')", [conversation]), /Invalid reader/);
  await assert.rejects(db.query("select public.support_mark_read_through('00000000-0000-4000-8000-000000000002',$1,'admin')", [first]), /Message not found/);
});

test("收件箱和已读函数仅开放服务角色", async () => {
  const { rows } = await db.query(`select
    has_function_privilege('anon','public.support_admin_inbox(text,text,integer,integer)','execute') as anon,
    has_function_privilege('authenticated','public.support_mark_read_through(uuid,uuid,text)','execute') as auth,
    has_function_privilege('service_role','public.support_mark_read_through(uuid,uuid,text)','execute') as service`);
  assert.deepEqual(rows[0], { anon: false, auth: false, service: true });
});
