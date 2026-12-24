-- Record only user-initiated capture attempts. Recovery never initiates a charge.
alter table public.web_stripe_orders
  add column if not exists capture_attempted_at timestamptz,
  add column if not exists next_capture_check_at timestamptz;
create index if not exists web_orders_capture_recovery_idx
  on public.web_stripe_orders (next_capture_check_at)
  where status = 'checkout_created' and capture_attempted_at is not null;
