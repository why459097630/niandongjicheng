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

  create table public.support_conversations(id uuid primary key);
  create table public.support_messages(id uuid primary key, conversation_id uuid not null);
  create table public.support_auto_reply_settings(id boolean primary key);

  create function public.support_mark_admin_read(p_conversation_id uuid) returns integer
    language sql security definer as $$ select 1 $$;
  create function public.support_mark_user_read(p_conversation_id uuid) returns integer
    language sql security definer as $$ select 1 $$;
  create function public.support_send_admin_message(p_conversation_id uuid, p_body text, p_admin_user_id uuid) returns integer
    language sql security definer as $$ select 1 $$;
  create function public.support_send_user_message(p_conversation_id uuid, p_body text) returns integer
    language sql security definer as $$ select 1 $$;

  grant all privileges on table public.support_conversations, public.support_messages, public.support_auto_reply_settings
    to anon, authenticated, service_role;
  grant execute on function public.support_mark_admin_read(uuid), public.support_mark_user_read(uuid),
    public.support_send_admin_message(uuid, text, uuid), public.support_send_user_message(uuid, text)
    to public, anon, authenticated, service_role;
`);

const migration = await readFile(
  new URL("../../supabase/migrations/20261224170000_restrict_support_chat_client_access.sql", import.meta.url),
  "utf8"
);
await db.exec(migration);

test("客服表不向匿名和普通登录客户端开放，服务端服务角色仍可访问", async () => {
  const { rows } = await db.query(`
    select
      has_table_privilege('anon', 'public.support_conversations', 'select') as anon_read_conversations,
      has_table_privilege('authenticated', 'public.support_messages', 'insert') as user_insert_messages,
      has_table_privilege('anon', 'public.support_auto_reply_settings', 'update') as anon_update_settings,
      has_table_privilege('service_role', 'public.support_conversations', 'select') as service_read_conversations,
      has_table_privilege('service_role', 'public.support_messages', 'insert') as service_insert_messages,
      has_table_privilege('service_role', 'public.support_auto_reply_settings', 'update') as service_update_settings
  `);

  assert.equal(rows[0].anon_read_conversations, false);
  assert.equal(rows[0].user_insert_messages, false);
  assert.equal(rows[0].anon_update_settings, false);
  assert.equal(rows[0].service_read_conversations, true);
  assert.equal(rows[0].service_insert_messages, true);
  assert.equal(rows[0].service_update_settings, true);
});

test("客服 SECURITY DEFINER RPC 仅由服务端服务角色执行", async () => {
  const { rows } = await db.query(`
    select
      has_function_privilege('anon', 'public.support_mark_admin_read(uuid)', 'execute') as anon_mark_admin_read,
      has_function_privilege('authenticated', 'public.support_send_user_message(uuid,text)', 'execute') as user_send_message,
      has_function_privilege('anon', 'public.support_send_admin_message(uuid,text,uuid)', 'execute') as anon_send_admin,
      has_function_privilege('service_role', 'public.support_mark_admin_read(uuid)', 'execute') as service_mark_admin_read,
      has_function_privilege('service_role', 'public.support_mark_user_read(uuid)', 'execute') as service_mark_user_read,
      has_function_privilege('service_role', 'public.support_send_user_message(uuid,text)', 'execute') as service_send_user,
      has_function_privilege('service_role', 'public.support_send_admin_message(uuid,text,uuid)', 'execute') as service_send_admin
  `);

  assert.equal(rows[0].anon_mark_admin_read, false);
  assert.equal(rows[0].user_send_message, false);
  assert.equal(rows[0].anon_send_admin, false);
  assert.equal(rows[0].service_mark_admin_read, true);
  assert.equal(rows[0].service_mark_user_read, true);
  assert.equal(rows[0].service_send_user, true);
  assert.equal(rows[0].service_send_admin, true);
});
