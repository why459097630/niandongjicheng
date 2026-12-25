alter table public.web_stripe_orders
  add column if not exists unpaid_closed_at timestamptz,
  add column if not exists payment_reversed_at timestamptz,
  add column if not exists provider_reversal_event_id text,
  add column if not exists reversal_cloud_state text,
  add column if not exists reversal_cloud_synced_at timestamptz;

alter table public.web_stripe_orders drop constraint if exists web_stripe_orders_status_check;
alter table public.web_stripe_orders add constraint web_stripe_orders_status_check
  check (status in ('created','checkout_created','paid','processing','processed','failed',
    'manual_review_required','refund_pending','refunded','canceled','payment_reversed'));
alter table public.web_stripe_orders add constraint web_orders_reversal_state_check
  check (reversal_cloud_state is null or reversal_cloud_state in ('blocked','reversed','review'));
alter table public.web_stripe_orders add constraint web_orders_reversal_evidence_check
  check (status <> 'payment_reversed' or
    (payment_reversed_at is not null and provider_reversal_event_id is not null));

create or replace function public.ndjc_keep_payment_reversed()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status = 'payment_reversed' and
     (new.status <> 'payment_reversed' or new.payment_reversed_at is distinct from old.payment_reversed_at
      or new.provider_reversal_event_id is distinct from old.provider_reversal_event_id) then
    raise exception 'Reversed payment is terminal';
  end if;
  return new;
end $$;
revoke all on function public.ndjc_keep_payment_reversed() from public, anon, authenticated;
create trigger ndjc_keep_payment_reversed before update on public.web_stripe_orders
  for each row execute function public.ndjc_keep_payment_reversed();

create index if not exists web_orders_reversal_sync_idx on public.web_stripe_orders (payment_reversed_at)
  where status='payment_reversed' and reversal_cloud_synced_at is null;
