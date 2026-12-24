-- Refund state is persisted before contacting a payment provider.
alter table public.web_stripe_orders
  add column if not exists refund_started_at timestamptz,
  add column if not exists provider_refund_id text,
  add column if not exists provider_refund_status text;

create index if not exists web_orders_due_compensation_idx
  on public.web_stripe_orders (next_retry_at)
  where status = 'failed' and compensation_status = 'pending_retry';

create index if not exists web_orders_payment_review_idx
  on public.web_stripe_orders (status, updated_at);
