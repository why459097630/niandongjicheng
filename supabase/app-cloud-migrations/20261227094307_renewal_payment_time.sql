-- Record the provider-verified payment time even for a webhook that arrives
-- before the browser return. The existing store lock and guard serialize this
-- with cleanup and refund preparation.
create or replace function public.ndjc_record_renewal_payment(
  p_order_id text, p_store_id text, p_paid_at timestamptz
) returns void language plpgsql security definer set search_path = '' as $$
declare receipt_store text;
begin
  if nullif(btrim(p_order_id),'') is null or nullif(btrim(p_store_id),'') is null
    or p_paid_at is null or p_paid_at > clock_timestamp()+interval '5 minutes' then
    raise exception 'Invalid payment evidence';
  end if;
  perform 1 from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  select store_id into receipt_store from public.cloud_renewal_applications where order_id=p_order_id;
  if found then
    if receipt_store <> p_store_id then raise exception 'Order mismatch'; end if;
    return;
  end if;
  perform public.ndjc_begin_cloud_renewal(p_order_id,p_store_id);
  update public.ndjc_renewal_holds set paid_at=coalesce(paid_at,least(p_paid_at,clock_timestamp()))
    where order_id=p_order_id and store_id=p_store_id;
  if not found then raise exception 'Order mismatch'; end if;
end $$;
revoke all on function public.ndjc_record_renewal_payment(text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.ndjc_record_renewal_payment(text,text,timestamptz) to service_role;
