import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
after(async () => db.close());

await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create table public.support_conversations (
    id uuid primary key, status text not null default 'open',
    last_message_preview text, last_message_at timestamptz, updated_at timestamptz,
    admin_unread_count integer default 0, user_unread_count integer default 0,
    auto_reply_pending_message_id uuid, auto_reply_pending_at timestamptz,
    auto_reply_last_sent_for_message_id uuid
  );
  create table public.support_messages (
    id uuid primary key default gen_random_uuid(), conversation_id uuid not null references public.support_conversations(id),
    sender_role text not null, body text not null, admin_user_id uuid, created_at timestamptz not null
  );
  create table public.support_auto_reply_settings (
    id boolean primary key, enabled boolean not null, reply_text text not null, delay_seconds integer not null
  );
  insert into public.support_auto_reply_settings values (true, true, 'Automatic reply', 0);
  insert into public.support_conversations(id) values ('11111111-1111-4111-8111-111111111111');
`);

const migration = await readFile(new URL("../../supabase/migrations/20261224091726_support_auto_reply_atomic.sql", import.meta.url), "utf8");
await db.exec(migration);
const id = "11111111-1111-4111-8111-111111111111";

async function query(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

test("自动回复权限仅开放给服务端", async () => {
  const [row] = await query(`select
    has_function_privilege('anon', 'public.support_process_auto_reply(uuid)', 'execute') as anon,
    has_function_privilege('authenticated', 'public.support_process_due_auto_replies()', 'execute') as authenticated,
    has_function_privilege('service_role', 'public.support_process_due_auto_replies()', 'execute') as service`);
  assert.deepEqual(row, { anon: false, authenticated: false, service: true });
});

test("访客消息安排回复，重复处理只发送一次", async () => {
  const [sent] = await query("select * from public.support_send_user_message($1, 'Question')", [id]);
  const [pending] = await query("select auto_reply_pending_message_id as id from public.support_conversations where id = $1", [id]);
  assert.equal(pending.id, sent.message_id);
  assert.equal((await query("select public.support_process_due_auto_replies() as count"))[0].count, 1);
  assert.equal((await query("select public.support_process_auto_reply($1) as sent", [id]))[0].sent, false);
  assert.equal((await query("select count(*)::int as count from public.support_messages where sender_role = 'admin'"))[0].count, 1);
});

test("人工回复取消待发送任务", async () => {
  await query("select * from public.support_send_user_message($1, 'Another question')", [id]);
  await query("select * from public.support_send_admin_message($1, 'Manual reply', null)", [id]);
  assert.equal((await query("select public.support_process_auto_reply($1) as sent", [id]))[0].sent, false);
});

test("发送失败回滚，任务可以重试", async () => {
  await query("select * from public.support_send_user_message($1, 'Retry question')", [id]);
  await db.exec(`create function public.fail_admin_insert() returns trigger language plpgsql as $$
    begin if new.sender_role = 'admin' then raise exception 'simulated failure'; end if; return new; end; $$;
    create trigger fail_admin_insert before insert on public.support_messages for each row execute function public.fail_admin_insert();`);
  await assert.rejects(query("select public.support_process_auto_reply($1)", [id]));
  assert.ok((await query("select auto_reply_pending_message_id as id from public.support_conversations where id = $1", [id]))[0].id);
  assert.equal((await query("select public.support_process_due_auto_replies() as count"))[0].count, 0);
  await db.exec("drop trigger fail_admin_insert on public.support_messages;");
  assert.equal((await query("select public.support_process_due_auto_replies() as count"))[0].count, 1);
});

test("关闭会话及禁用设置不会发送过期回复", async () => {
  await query("select * from public.support_send_user_message($1, 'Close question')", [id]);
  await query("update public.support_conversations set status = 'closed' where id = $1", [id]);
  assert.equal((await query("select public.support_process_auto_reply($1) as sent", [id]))[0].sent, false);
  await query("select * from public.support_send_user_message($1, 'Reopen question')", [id]);
  await db.exec("update public.support_auto_reply_settings set enabled = false where id = true;");
  await db.exec("update public.support_auto_reply_settings set enabled = true where id = true;");
  assert.equal((await query("select public.support_process_auto_reply($1) as sent", [id]))[0].sent, false);
});

test("延迟未到时保留任务，较新访客消息替换旧任务", async () => {
  await db.exec("update public.support_auto_reply_settings set delay_seconds = 300 where id = true;");
  await query("select * from public.support_send_user_message($1, 'First')", [id]);
  const [second] = await query("select * from public.support_send_user_message($1, 'Second')", [id]);
  assert.equal((await query("select public.support_process_auto_reply($1) as sent", [id]))[0].sent, false);
  assert.equal((await query("select auto_reply_pending_message_id as id from public.support_conversations where id = $1", [id]))[0].id, second.message_id);
});
