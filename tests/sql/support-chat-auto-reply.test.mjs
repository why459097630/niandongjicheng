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
  create schema cron;
  create table cron.job(jobid bigint generated always as identity primary key, jobname text unique, schedule text, command text, active boolean default true);
  create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint
  language plpgsql as $$
  begin
    insert into cron.job(jobname, schedule, command) values (p_name, p_schedule, p_command)
      on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
    return 1;
  end $$;
  create function cron.alter_job(job_id bigint, active boolean) returns void language plpgsql as $$
  begin update cron.job set active = $2 where jobid = $1; end $$;
  create table public.support_conversations (
    id uuid primary key default gen_random_uuid(),
    status text not null default 'open',
    last_message_preview text,
    last_message_at timestamptz not null default now(),
    admin_unread_count integer not null default 0,
    user_unread_count integer not null default 0,
    updated_at timestamptz not null default now(),
    auto_reply_pending_message_id uuid,
    auto_reply_pending_at timestamptz,
    auto_reply_last_sent_for_message_id uuid
  );
  create table public.support_messages (
    id uuid primary key default gen_random_uuid(),
    conversation_id uuid not null references public.support_conversations(id),
    sender_role text not null,
    body text not null,
    admin_user_id uuid,
    read_by_admin_at timestamptz,
    read_by_user_at timestamptz,
    created_at timestamptz not null default now()
  );
  create table public.support_auto_reply_settings (
    id boolean primary key default true,
    enabled boolean not null default false,
    reply_text text not null,
    delay_seconds integer not null default 10
  );
  insert into public.support_auto_reply_settings values (true, true, 'Automatic reply', 30);
`);

for (const name of [
  "20261224091726_support_auto_reply_atomic.sql",
  "20261224102303_support_chat_auto_reply.sql",
  "20261224112925_consolidate_support_chat_workers.sql",
]) {
  if (name.includes("consolidate")) {
    await db.query("select cron.schedule('support-auto-reply', '10 seconds', 'select public.support_process_due_auto_replies()')");
  }
  const migration = await readFile(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8");
  await db.exec(migration);
}

async function createConversation(id, status = "open") {
  await db.query("insert into public.support_conversations(id, status) values ($1, $2)", [id, status]);
}

async function makeDue(id) {
  await db.query("update public.support_conversations set auto_reply_pending_at = now() - interval '1 second' where id = $1", [id]);
}

async function state(id) {
  return (await db.query(`select status, admin_unread_count, user_unread_count,
    auto_reply_pending_message_id, auto_reply_pending_at, auto_reply_last_sent_for_message_id
    from public.support_conversations where id = $1`, [id])).rows[0];
}

async function countMessages(id, role) {
  return (await db.query("select count(*)::int as n from public.support_messages where conversation_id = $1 and sender_role = $2", [id, role])).rows[0].n;
}

test("访客消息重新打开会话并原子安排到期自动回复", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  await createConversation(id, "closed");
  const sent = (await db.query("select * from public.support_send_user_message($1, $2)", [id, "Question"])).rows[0];
  const current = await state(id);
  assert.equal(current.status, "open");
  assert.equal(current.admin_unread_count, 1);
  assert.equal(current.auto_reply_pending_message_id, sent.message_id);
  assert.ok(current.auto_reply_pending_at);
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 0);
  await makeDue(id);
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 1);
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 0);
  assert.equal(await countMessages(id, "admin"), 1);
  assert.equal((await state(id)).auto_reply_last_sent_for_message_id, sent.message_id);
  assert.equal((await state(id)).auto_reply_pending_message_id, null);
});

test("人工回复取消等待中的自动回复，关闭会话不发送自动回复", async () => {
  const manualId = "22222222-2222-4222-8222-222222222222";
  const closedId = "33333333-3333-4333-8333-333333333333";
  await createConversation(manualId);
  await createConversation(closedId);
  await db.query("select * from public.support_send_user_message($1, 'Question')", [manualId]);
  await db.query("select * from public.support_send_admin_message($1, 'Human reply', null)", [manualId]);
  await db.query("select * from public.support_send_user_message($1, 'Question')", [closedId]);
  await makeDue(closedId);
  await db.query("update public.support_conversations set status = 'closed' where id = $1", [closedId]);
  assert.equal((await state(manualId)).auto_reply_pending_message_id, null);
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 0);
  assert.equal(await countMessages(manualId, "admin"), 1);
  assert.equal(await countMessages(closedId, "admin"), 0);
  assert.equal((await state(closedId)).auto_reply_pending_message_id, null);
});

test("自动回复写入失败后保留任务，下次可重试且不重复", async () => {
  const id = "44444444-4444-4444-8444-444444444444";
  await createConversation(id);
  await db.query("select * from public.support_send_user_message($1, 'Question')", [id]);
  await makeDue(id);
  await db.exec(`
    create function public.test_fail_auto_reply() returns trigger language plpgsql as $$
    begin
      if new.sender_role = 'admin' then raise exception 'simulated failure'; end if;
      return new;
    end $$;
    create trigger test_fail_auto_reply before insert on public.support_messages
      for each row execute function public.test_fail_auto_reply();
  `);
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 0);
  assert.ok((await state(id)).auto_reply_pending_message_id);
  assert.equal(await countMessages(id, "admin"), 0);
  await db.exec("drop trigger test_fail_auto_reply on public.support_messages; drop function public.test_fail_auto_reply();");
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 1);
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 0);
  assert.equal(await countMessages(id, "admin"), 1);
});

test("定时任务和函数权限仅向服务端开放", async () => {
  const row = (await db.query(`select
    has_function_privilege('anon', 'public.support_process_due_auto_replies()', 'execute') as anon_execute,
    has_function_privilege('authenticated', 'public.support_process_due_auto_replies()', 'execute') as user_execute,
    has_function_privilege('service_role', 'public.support_process_due_auto_replies()', 'execute') as service_execute,
    (select schedule from cron.job where jobname = 'support-auto-reply') as schedule
  `)).rows[0];
  assert.equal(row.anon_execute, false);
  assert.equal(row.user_execute, false);
  assert.equal(row.service_execute, true);
  assert.equal(row.schedule, "10 seconds");
  assert.equal((await db.query("select active from cron.job where jobname = 'ndjc-support-auto-reply'")).rows[0].active, false);
});

test("关闭自动回复立即取消等待任务，重新开启不会发送旧回复", async () => {
  const id = "55555555-5555-4555-8555-555555555555";
  await createConversation(id);
  await db.query("select * from public.support_send_user_message($1, 'Question')", [id]);
  await db.query("update public.support_auto_reply_settings set enabled = false where id = true");
  assert.equal((await state(id)).auto_reply_pending_message_id, null);
  await db.query("update public.support_auto_reply_settings set enabled = true where id = true");
  assert.equal((await db.query("select public.support_process_due_auto_replies() as n")).rows[0].n, 0);
  assert.equal(await countMessages(id, "admin"), 0);
});

test("已读仅清除当前会话对应方向的未读计数", async () => {
  const first = "66666666-6666-4666-8666-666666666666";
  const second = "77777777-7777-4777-8777-777777777777";
  await createConversation(first);
  await createConversation(second);
  await db.query("select * from public.support_send_user_message($1, 'First')", [first]);
  await db.query("select * from public.support_send_user_message($1, 'Second')", [second]);
  await db.query("select * from public.support_send_admin_message($1, 'Reply', null)", [first]);
  await db.query("select public.support_mark_admin_read($1)", [first]);
  assert.equal((await state(first)).admin_unread_count, 0);
  assert.equal((await state(first)).user_unread_count, 1);
  assert.equal((await state(second)).admin_unread_count, 1);
  await db.query("select public.support_mark_user_read($1)", [first]);
  assert.equal((await state(first)).user_unread_count, 0);
  const unread = (await db.query("select count(*)::int as n from public.support_messages where conversation_id = $1 and read_by_admin_at is null and sender_role = 'user'", [second])).rows[0].n;
  assert.equal(unread, 1);
});
