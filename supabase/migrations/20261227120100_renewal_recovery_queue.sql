alter table public.web_stripe_orders add column if not exists unpaid_cloud_closed_at timestamptz;
create index if not exists web_renewal_checkout_recovery_idx
  on public.web_stripe_orders(next_capture_check_at,created_at)
  where order_kind='renew_cloud' and status='checkout_created';
create index if not exists web_renewal_cloud_close_idx
  on public.web_stripe_orders(created_at)
  where unpaid_closed_at is not null and unpaid_cloud_closed_at is null;
