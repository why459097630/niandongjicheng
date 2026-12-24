-- Serialize message changes on the conversation row. A failed send rolls back
-- the pending state along with the message and conversation updates.
create or replace function public.support_send_user_message(p_conversation_id uuid, p_body text)
returns table(message_id uuid, sent_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_id uuid;
  v_body text := left(trim(coalesce(p_body, '')), 4000);
  v_enabled boolean := false;
  v_delay integer := 10;
begin
  if v_body = '' then raise exception 'Message body is required.'; end if;
  perform 1 from public.support_conversations where id = p_conversation_id for no key update;
  if not found then raise exception 'Conversation not found.'; end if;
  v_now := clock_timestamp();
  select enabled, greatest(0, least(300, delay_seconds)) into v_enabled, v_delay
    from public.support_auto_reply_settings where id = true;
  insert into public.support_messages (conversation_id, sender_role, body, created_at)
    values (p_conversation_id, 'user', v_body, v_now) returning id into v_id;
  update public.support_conversations set
    status = 'open', last_message_preview = left(v_body, 160), last_message_at = v_now,
    admin_unread_count = coalesce(admin_unread_count, 0) + 1, user_unread_count = 0,
    updated_at = v_now,
    auto_reply_pending_message_id = case when coalesce(v_enabled, false) then v_id else null end,
    auto_reply_pending_at = case when coalesce(v_enabled, false)
      then v_now + make_interval(secs => coalesce(v_delay, 10)) else null end
    where id = p_conversation_id;
  return query select v_id, v_now;
end;
$$;

create or replace function public.support_send_admin_message(p_conversation_id uuid, p_body text, p_admin_user_id uuid)
returns table(message_id uuid, sent_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_id uuid;
  v_status text;
  v_body text := left(trim(coalesce(p_body, '')), 4000);
begin
  if v_body = '' then raise exception 'Message body is required.'; end if;
  select status into v_status from public.support_conversations where id = p_conversation_id for no key update;
  if not found or v_status <> 'open' then raise exception 'Conversation is closed or missing.'; end if;
  v_now := clock_timestamp();
  insert into public.support_messages (conversation_id, sender_role, body, admin_user_id, created_at)
    values (p_conversation_id, 'admin', v_body, p_admin_user_id, v_now) returning id into v_id;
  update public.support_conversations set
    last_message_preview = left(v_body, 160), last_message_at = v_now,
    user_unread_count = coalesce(user_unread_count, 0) + 1, updated_at = v_now,
    auto_reply_pending_message_id = null, auto_reply_pending_at = null
    where id = p_conversation_id;
  return query select v_id, v_now;
end;
$$;

create or replace function public.support_process_auto_reply(p_conversation_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_conversation public.support_conversations%rowtype;
  v_settings public.support_auto_reply_settings%rowtype;
  v_latest_id uuid;
  v_latest_role text;
begin
  select * into v_conversation from public.support_conversations
    where id = p_conversation_id for no key update;
  if not found or v_conversation.auto_reply_pending_message_id is null then return false; end if;
  select * into v_settings from public.support_auto_reply_settings where id = true;
  if not coalesce(v_settings.enabled, false) or v_conversation.status <> 'open'
     or v_conversation.auto_reply_last_sent_for_message_id = v_conversation.auto_reply_pending_message_id then
    update public.support_conversations set auto_reply_pending_message_id = null, auto_reply_pending_at = null
      where id = p_conversation_id;
    return false;
  end if;
  if v_conversation.auto_reply_pending_at is null or v_conversation.auto_reply_pending_at > clock_timestamp() then
    return false;
  end if;
  select id, sender_role into v_latest_id, v_latest_role from public.support_messages
    where conversation_id = p_conversation_id order by created_at desc, id desc limit 1;
  if v_latest_id is distinct from v_conversation.auto_reply_pending_message_id or v_latest_role is distinct from 'user' then
    update public.support_conversations set auto_reply_pending_message_id = null, auto_reply_pending_at = null
      where id = p_conversation_id;
    return false;
  end if;
  if nullif(trim(v_settings.reply_text), '') is null then return false; end if;
  perform public.support_send_admin_message(p_conversation_id, trim(v_settings.reply_text), null);
  update public.support_conversations set auto_reply_last_sent_for_message_id = v_latest_id
    where id = p_conversation_id;
  return true;
end;
$$;

create or replace function public.support_clear_disabled_auto_replies()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not new.enabled then
    update public.support_conversations set auto_reply_pending_message_id = null, auto_reply_pending_at = null
      where auto_reply_pending_message_id is not null;
  end if;
  return new;
end;
$$;

drop trigger if exists support_clear_disabled_auto_replies on public.support_auto_reply_settings;
create trigger support_clear_disabled_auto_replies after insert or update of enabled on public.support_auto_reply_settings
  for each row execute function public.support_clear_disabled_auto_replies();

create index if not exists support_conversations_pending_auto_reply_idx
  on public.support_conversations (auto_reply_pending_at)
  where auto_reply_pending_message_id is not null;

create or replace function public.support_process_due_auto_replies()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  for v_id in select id from public.support_conversations
    where auto_reply_pending_message_id is not null and auto_reply_pending_at <= clock_timestamp()
    order by auto_reply_pending_at limit 100 for no key update skip locked
  loop
    begin
      if public.support_process_auto_reply(v_id) then v_count := v_count + 1; end if;
    exception when others then
      -- The subtransaction rolls back this attempt. The pending item remains retryable.
      raise warning 'Support automatic reply attempt failed for conversation %', v_id;
    end;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.support_send_user_message(uuid, text),
  public.support_send_admin_message(uuid, text, uuid), public.support_process_auto_reply(uuid),
  public.support_clear_disabled_auto_replies(), public.support_process_due_auto_replies() from public, anon, authenticated;
grant execute on function public.support_send_user_message(uuid, text),
  public.support_send_admin_message(uuid, text, uuid), public.support_process_auto_reply(uuid),
  public.support_process_due_auto_replies() to service_role;

-- Supabase Cron runs independently of an open browser. Local PostgreSQL tests
-- can exercise the worker without installing the optional pg_cron extension.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('support-auto-reply', '10 seconds', 'select public.support_process_due_auto_replies()');
  end if;
end;
$$;
