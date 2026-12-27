-- Serialize new and legacy checkout reservations for each merchant.
create or replace function public.ndjc_reserve_renew_checkout_v2(
  p_user_id uuid, p_store_id text, p_renew_id text, p_amount integer, p_currency text,
  p_price_id text, p_ciphertext text, p_iv text, p_tag text, p_source text, p_merchant_name text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare r public.web_stripe_orders%rowtype;
begin
  if p_user_id is null or nullif(btrim(p_store_id),'') is null or p_renew_id is null
    or p_renew_id not in ('30d','90d','180d') or p_amount is null or p_amount <= 0
    or p_currency is null or p_currency !~ '^[a-z]{3}$'
    or p_price_id is distinct from 'paypal:renew_cloud:' || p_renew_id
    or p_source is null or p_source not in ('web','pwa') then
    raise exception 'Invalid renewal checkout';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_store_id, 8412));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text || ':' || p_store_id, 0));
  select * into r from public.web_stripe_orders
    where order_kind='renew_cloud' and store_id=p_store_id and paid_at is not null
      and status in ('paid','processing','failed','manual_review_required','refund_pending')
    order by created_at limit 1;
  if found then return jsonb_build_object('decision','busy'); end if;
  select * into r from public.web_stripe_orders
    where order_kind='renew_cloud' and store_id=p_store_id and status in ('created','checkout_created')
    order by created_at, id limit 1 for update;
  if found then
    -- A creation without a provider session cannot be paid through this application.
    if r.status='created' and r.stripe_session_id is null and r.capture_attempted_at is null
      and r.created_at < now()-interval '10 minutes' then
      update public.web_stripe_orders set status='canceled', canceled_at=now()
        where id=r.id and status='created' and stripe_session_id is null;
    elsif r.user_id=p_user_id and r.renew_id=p_renew_id and r.amount_total=p_amount
      and lower(r.currency)=p_currency and r.price_id=p_price_id and r.checkout_source=p_source then
      return jsonb_build_object('decision',case when r.status='created' then 'create' else 'reuse' end,
        'order',to_jsonb(r));
    else
      return jsonb_build_object('decision','busy');
    end if;
  end if;
  insert into public.web_stripe_orders(order_kind,user_id,store_id,renew_id,status,amount_subtotal,
    amount_total,currency,price_id,payload_ciphertext,payload_iv,payload_tag,checkout_source,merchant_name)
  values ('renew_cloud',p_user_id,p_store_id,p_renew_id,'created',p_amount,p_amount,p_currency,p_price_id,
    p_ciphertext,p_iv,p_tag,p_source,left(nullif(btrim(p_merchant_name),''),200)) returning * into r;
  return jsonb_build_object('decision','create','order',to_jsonb(r));
end $$;

-- Capture claims also serialize old checkout links that predate the new reservation.
create or replace function public.ndjc_claim_renew_capture(p_order_id uuid, p_store_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_store_id,8412));
  if exists(select 1 from public.web_stripe_orders where store_id=p_store_id and id<>p_order_id
    and order_kind='renew_cloud' and (status in ('paid','processing','refund_pending')
      or (status in ('failed','manual_review_required') and paid_at is not null)
      or (status='checkout_created' and capture_attempted_at is not null))) then return false; end if;
  update public.web_stripe_orders set capture_attempted_at=coalesce(capture_attempted_at,now()),
    next_capture_check_at=now()+interval '5 minutes'
    where id=p_order_id and store_id=p_store_id and order_kind='renew_cloud'
      and status='checkout_created' and paid_at is null;
  return found;
end $$;
revoke all on function public.ndjc_reserve_renew_checkout_v2(uuid,text,text,integer,text,text,text,text,text,text,text),
  public.ndjc_claim_renew_capture(uuid,text) from public, anon, authenticated;
grant execute on function public.ndjc_reserve_renew_checkout_v2(uuid,text,text,integer,text,text,text,text,text,text,text),
  public.ndjc_claim_renew_capture(uuid,text) to service_role;
