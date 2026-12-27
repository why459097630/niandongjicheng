alter table public.web_stripe_orders
  add column if not exists refund_submit_lease_until timestamptz,
  add column if not exists refund_last_attempt_at timestamptz;

-- Prevent concurrent workers and administrators from submitting the same refund.
-- Outside the automatic replay window, only an explicitly confirmed admin may proceed.
create or replace function public.ndjc_claim_renew_refund_submit(p_order_id uuid, p_confirmed boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.web_stripe_orders set refund_submit_lease_until=now()+interval '90 seconds',
    refund_last_attempt_at=now()
  where id=p_order_id and order_kind='renew_cloud' and status='refund_pending'
    and provider_refund_id is null and stripe_refund_id is null
    and (refund_submit_lease_until is null or refund_submit_lease_until <= now())
    and (p_confirmed or (refund_started_at > now()-interval '6 hours'
      and provider_refund_status is distinct from 'review_required'))
    and (not p_confirmed or refund_last_attempt_at is null
      or refund_last_attempt_at < now()-interval '2 minutes');
  return found;
end $$;
revoke all on function public.ndjc_claim_renew_refund_submit(uuid,boolean) from public, anon, authenticated;
grant execute on function public.ndjc_claim_renew_refund_submit(uuid,boolean) to service_role;
