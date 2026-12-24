-- Serialize only renewal checkout creation for the same user and store.
create or replace function public.ndjc_reserve_renew_checkout(
  p_user_id uuid, p_store_id text, p_renew_id text,
  p_amount integer, p_currency text, p_price_id text,
  p_ciphertext text, p_iv text, p_tag text
) returns setof public.web_stripe_orders
language plpgsql security invoker set search_path = '' as $$
begin
  if p_user_id is null or nullif(btrim(p_store_id), '') is null
    or p_renew_id is null or p_renew_id not in ('30d','90d','180d') or p_amount is null or p_amount <= 0
    or p_currency is null or p_currency !~ '^[a-z]{3}$' or p_price_id is null or p_price_id <> 'paypal:renew_cloud:' || p_renew_id then
    raise exception 'Invalid renewal checkout';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text || ':' || p_store_id, 0));
  if exists (select 1 from public.web_stripe_orders
    where order_kind = 'renew_cloud' and user_id = p_user_id and store_id = p_store_id
      and created_at >= now() - interval '60 seconds'
      and status in ('created','checkout_created','paid','processing')) then
    return;
  end if;
  return query insert into public.web_stripe_orders
    (order_kind,user_id,store_id,renew_id,status,amount_subtotal,amount_total,currency,price_id,
     payload_ciphertext,payload_iv,payload_tag)
    values ('renew_cloud',p_user_id,p_store_id,p_renew_id,'created',p_amount,p_amount,p_currency,p_price_id,
      p_ciphertext,p_iv,p_tag) returning *;
end;
$$;
revoke all on function public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.ndjc_reserve_renew_checkout(uuid,text,text,integer,text,text,text,text,text) to service_role;
