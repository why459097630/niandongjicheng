alter table public.web_stripe_orders
  add column if not exists checkout_source text,
  add column if not exists merchant_name text;

alter table public.web_stripe_orders
  add constraint web_orders_checkout_source_check
  check (checkout_source is null or checkout_source in ('web','pwa'));

create index if not exists web_orders_renew_paid_idx
  on public.web_stripe_orders (paid_at desc, id)
  where order_kind = 'renew_cloud' and paid_at is not null;
create index if not exists web_orders_provider_session_idx
  on public.web_stripe_orders (stripe_session_id);
create index if not exists web_orders_provider_payment_idx
  on public.web_stripe_orders (stripe_payment_intent_id);

-- Preserve the old RPC signature for already deployed callers.
create or replace function public.ndjc_reserve_renew_checkout(
  p_user_id uuid, p_store_id text, p_renew_id text, p_amount integer,
  p_currency text, p_price_id text, p_ciphertext text, p_iv text, p_tag text,
  p_source text, p_merchant_name text
) returns setof public.web_stripe_orders
language plpgsql security invoker set search_path = '' as $$
declare result public.web_stripe_orders%rowtype;
begin
  if p_source not in ('web','pwa') or p_source is null then raise exception 'Invalid source'; end if;
  select * into result from public.ndjc_reserve_renew_checkout(
    p_user_id,p_store_id,p_renew_id,p_amount,p_currency,p_price_id,p_ciphertext,p_iv,p_tag);
  if not found then return; end if;
  update public.web_stripe_orders set checkout_source=p_source, merchant_name=left(nullif(btrim(p_merchant_name),''),200)
    where id=result.id returning * into result;
  return next result;
end $$;
revoke all on function public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text,text,text)
  to service_role;

-- Keep actionable payments ahead of completed history on the first page.
alter table public.web_stripe_orders add column if not exists admin_priority smallint
  generated always as (case
    when status in ('manual_review_required','failed','refund_pending') then 0
    when status in ('paid','processing') then 1
    else 2 end) stored;
create index if not exists web_orders_admin_priority_idx
  on public.web_stripe_orders (admin_priority, paid_at desc, id)
  where paid_at is not null;
