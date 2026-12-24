revoke all privileges on table
  public.support_conversations,
  public.support_messages,
  public.support_auto_reply_settings
from public, anon, authenticated;

grant select, insert, update, delete on table
  public.support_conversations,
  public.support_messages,
  public.support_auto_reply_settings
to service_role;

revoke all privileges on function public.support_mark_admin_read(uuid)
from public, anon, authenticated;
revoke all privileges on function public.support_mark_user_read(uuid)
from public, anon, authenticated;
revoke all privileges on function public.support_send_admin_message(uuid, text, uuid)
from public, anon, authenticated;
revoke all privileges on function public.support_send_user_message(uuid, text)
from public, anon, authenticated;

grant execute on function public.support_mark_admin_read(uuid) to service_role;
grant execute on function public.support_mark_user_read(uuid) to service_role;
grant execute on function public.support_send_admin_message(uuid, text, uuid) to service_role;
grant execute on function public.support_send_user_message(uuid, text) to service_role;
