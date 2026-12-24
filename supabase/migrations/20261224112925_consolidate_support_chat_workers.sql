-- Resolve overlapping workers created by the two support chat migrations.
-- Keep the previous job disabled for operational rollback.
select cron.alter_job(jobid, active := false)
  from cron.job where jobname = 'ndjc-support-auto-reply';
alter function public.support_process_due_auto_replies(integer)
  rename to support_process_due_auto_replies_batch;
alter table public.support_auto_reply_settings
  disable trigger support_cancel_disabled_auto_replies;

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

create or replace function public.support_mark_admin_read(p_conversation_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz;
begin
  perform 1 from public.support_conversations c where c.id = p_conversation_id for update;
  if not found then return; end if;
  v_now := clock_timestamp();
  update public.support_messages set read_by_admin_at = v_now
    where conversation_id = p_conversation_id and sender_role = 'user' and read_by_admin_at is null;
  update public.support_conversations set admin_unread_count = 0, updated_at = v_now where id = p_conversation_id;
end $$;

create or replace function public.support_mark_user_read(p_conversation_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz;
begin
  perform 1 from public.support_conversations c where c.id = p_conversation_id for update;
  if not found then return; end if;
  v_now := clock_timestamp();
  update public.support_messages set read_by_user_at = v_now
    where conversation_id = p_conversation_id and sender_role = 'admin' and read_by_user_at is null;
  update public.support_conversations set user_unread_count = 0, updated_at = v_now where id = p_conversation_id;
end $$;

