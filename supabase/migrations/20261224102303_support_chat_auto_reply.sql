-- Serialize chat writes and keep automatic replies in the same transaction.
create or replace function public.support_send_user_message(p_conversation_id uuid, p_body text)
returns table(message_id uuid, sent_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_id uuid;
  v_body text := left(trim(coalesce(p_body, '')), 4000);
  v_enabled boolean;
  v_delay integer;
begin
  if v_body = '' then raise exception 'Message body is required.'; end if;
  perform 1 from public.support_conversations c where c.id = p_conversation_id for update;
  if not found then raise exception 'Conversation not found.'; end if;
  v_now := clock_timestamp();
  select s.enabled and length(trim(s.reply_text)) > 0, greatest(0, least(300, s.delay_seconds))
    into v_enabled, v_delay from public.support_auto_reply_settings s where s.id = true;
  insert into public.support_messages(conversation_id, sender_role, body, created_at)
    values (p_conversation_id, 'user', v_body, v_now) returning id into v_id;
  update public.support_conversations c set status = 'open', last_message_preview = left(v_body, 160),
    last_message_at = v_now, admin_unread_count = coalesce(c.admin_unread_count, 0) + 1,
    user_unread_count = 0, updated_at = v_now,
    auto_reply_pending_message_id = case when v_enabled then v_id else null end,
    auto_reply_pending_at = case when v_enabled then v_now + make_interval(secs => coalesce(v_delay, 10)) else null end
    where c.id = p_conversation_id;
  return query select v_id, v_now;
end $$;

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
  select c.status into v_status from public.support_conversations c where c.id = p_conversation_id for update;
  if not found then raise exception 'Conversation not found.'; end if;
  if v_status = 'closed' then raise exception 'Conversation is closed.'; end if;
  v_now := clock_timestamp();
  insert into public.support_messages(conversation_id, sender_role, body, admin_user_id, created_at)
    values (p_conversation_id, 'admin', v_body, p_admin_user_id, v_now) returning id into v_id;
  update public.support_conversations c set status = 'open', last_message_preview = left(v_body, 160),
    last_message_at = v_now, user_unread_count = coalesce(c.user_unread_count, 0) + 1, updated_at = v_now,
    auto_reply_pending_message_id = null, auto_reply_pending_at = null where c.id = p_conversation_id;
  return query select v_id, v_now;
end $$;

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

create index if not exists support_conversations_auto_reply_due_idx
  on public.support_conversations(auto_reply_pending_at) where auto_reply_pending_message_id is not null;

create or replace function public.support_cancel_disabled_auto_replies()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not new.enabled then
    update public.support_conversations set auto_reply_pending_message_id = null, auto_reply_pending_at = null
      where auto_reply_pending_message_id is not null;
  end if;
  return new;
end $$;

create trigger support_cancel_disabled_auto_replies after update of enabled on public.support_auto_reply_settings
  for each row execute function public.support_cancel_disabled_auto_replies();
revoke all on function public.support_cancel_disabled_auto_replies() from public, anon, authenticated;

create or replace function public.support_process_due_auto_replies(p_limit integer default 100)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_enabled boolean;
  v_text text;
  v_count integer := 0;
  v_latest_id uuid;
  v_latest_role text;
  v_conversation record;
begin
  select s.enabled, trim(s.reply_text) into v_enabled, v_text
    from public.support_auto_reply_settings s where s.id = true;
  if not coalesce(v_enabled, false) or coalesce(v_text, '') = '' then
    update public.support_conversations set auto_reply_pending_message_id = null, auto_reply_pending_at = null
      where auto_reply_pending_message_id is not null;
    return 0;
  end if;
  for v_conversation in
    select c.id, c.status, c.auto_reply_pending_message_id, c.auto_reply_last_sent_for_message_id
    from public.support_conversations c
    where c.auto_reply_pending_message_id is not null and c.auto_reply_pending_at <= now()
    order by c.auto_reply_pending_at limit greatest(1, least(coalesce(p_limit, 100), 1000))
    for update skip locked
  loop
    begin
      select m.id, m.sender_role into v_latest_id, v_latest_role from public.support_messages m
        where m.conversation_id = v_conversation.id order by m.created_at desc, m.id desc limit 1;
      if v_conversation.status <> 'open' or v_latest_id is distinct from v_conversation.auto_reply_pending_message_id
        or v_latest_role is distinct from 'user'
        or v_conversation.auto_reply_last_sent_for_message_id = v_conversation.auto_reply_pending_message_id then
        update public.support_conversations set auto_reply_pending_message_id = null, auto_reply_pending_at = null
          where id = v_conversation.id;
        continue;
      end if;
      perform public.support_send_admin_message(v_conversation.id, v_text, null);
      update public.support_conversations set auto_reply_last_sent_for_message_id = v_conversation.auto_reply_pending_message_id
        where id = v_conversation.id;
      v_count := v_count + 1;
    exception when others then
      -- Keep the pending message for the next run; the subtransaction rolls back the send.
      raise warning 'Support auto reply failed for conversation %: %', v_conversation.id, sqlerrm;
    end;
  end loop;
  return v_count;
end $$;

revoke all on function public.support_process_due_auto_replies(integer) from public, anon, authenticated;
grant execute on function public.support_process_due_auto_replies(integer) to service_role;

select cron.schedule('ndjc-support-auto-reply', '10 seconds',
  'select public.support_process_due_auto_replies(100);');
