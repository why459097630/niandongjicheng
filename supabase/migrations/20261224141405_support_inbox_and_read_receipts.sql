-- Server-only inbox search and read receipts. Existing messages are preserved.
create or replace function public.support_admin_inbox(
  p_query text, p_filter text, p_offset integer, p_limit integer
) returns jsonb
language sql stable set search_path = '' as $$
  with latest as (
    select distinct on (
      case when user_id is not null then 'user:' || user_id::text
           else 'guest:' || guest_session_id end
    ) id, guest_session_id, user_id, user_email, user_name, source_path,
      latest_source_path, status, last_message_preview, last_message_at,
      admin_unread_count, user_unread_count, created_at, updated_at
    from public.support_conversations
    order by case when user_id is not null then 'user:' || user_id::text
                  else 'guest:' || guest_session_id end,
      last_message_at desc nulls last, id desc
  ), filtered as (
    select * from latest
    where (p_filter = 'all' or (p_filter = 'unread' and coalesce(admin_unread_count, 0) > 0)
      or (p_filter = 'closed' and status = 'closed'))
      and (coalesce(trim(p_query), '') = '' or strpos(lower(concat_ws(' ',
        user_email, user_name, source_path, latest_source_path, last_message_preview, status)),
        lower(trim(p_query))) > 0)
  ), page as (
    select * from filtered
    order by coalesce(admin_unread_count, 0) desc, last_message_at desc nulls last, id desc
    offset greatest(coalesce(p_offset, 0), 0)
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'stats', (select jsonb_build_object(
      'total', count(*), 'open', count(*) filter (where status = 'open'),
      'closed', count(*) filter (where status = 'closed'),
      'unread', coalesce(sum(admin_unread_count), 0),
      'unreadConversations', count(*) filter (where admin_unread_count > 0)
    ) from latest),
    'conversations', coalesce((select jsonb_agg(to_jsonb(page)
      order by coalesce(admin_unread_count, 0) desc, last_message_at desc nulls last, id desc)
      from page), '[]'::jsonb)
  );
$$;

create or replace function public.support_mark_read_through(
  p_conversation_id uuid, p_message_id uuid, p_reader text
) returns integer
language plpgsql set search_path = '' as $$
declare
  v_time timestamptz;
  v_now timestamptz;
  v_unread integer;
begin
  if p_reader not in ('admin', 'user') or p_reader is null then
    raise exception 'Invalid reader.';
  end if;
  perform 1 from public.support_conversations where id = p_conversation_id for update;
  if not found then raise exception 'Conversation not found.'; end if;
  select created_at into v_time from public.support_messages
    where id = p_message_id and conversation_id = p_conversation_id;
  if not found then raise exception 'Message not found in conversation.'; end if;
  v_now := clock_timestamp();
  if p_reader = 'admin' then
    update public.support_messages set read_by_admin_at = v_now
      where conversation_id = p_conversation_id and sender_role = 'user'
        and read_by_admin_at is null and (created_at, id) <= (v_time, p_message_id);
    select count(*) into v_unread from public.support_messages
      where conversation_id = p_conversation_id and sender_role = 'user' and read_by_admin_at is null;
    update public.support_conversations set admin_unread_count = v_unread, updated_at = v_now
      where id = p_conversation_id;
  else
    update public.support_messages set read_by_user_at = v_now
      where conversation_id = p_conversation_id and sender_role = 'admin'
        and read_by_user_at is null and (created_at, id) <= (v_time, p_message_id);
    select count(*) into v_unread from public.support_messages
      where conversation_id = p_conversation_id and sender_role = 'admin' and read_by_user_at is null;
    update public.support_conversations set user_unread_count = v_unread, updated_at = v_now
      where id = p_conversation_id;
  end if;
  return v_unread;
end;
$$;

revoke all on function public.support_admin_inbox(text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.support_mark_read_through(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.support_admin_inbox(text, text, integer, integer) to service_role;
grant execute on function public.support_mark_read_through(uuid, uuid, text) to service_role;
