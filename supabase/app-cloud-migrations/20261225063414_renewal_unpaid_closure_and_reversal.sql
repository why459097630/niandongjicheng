alter table public.ndjc_renewal_holds add column if not exists next_check_at timestamptz;
grant update (next_check_at) on public.ndjc_renewal_holds to service_role;

-- The Web worker closes the unpaid Web order before calling this function.
-- A permanent guard prevents a late request from recreating the hold or granting access.
create or replace function public.ndjc_close_unpaid_renewal(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if nullif(btrim(p_order_id),'') is null or nullif(btrim(p_store_id),'') is null then
    raise exception 'Order and store required';
  end if;
  perform 1 from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  if exists(select 1 from public.cloud_renewal_applications where order_id=p_order_id)
    or exists(select 1 from public.ndjc_renewal_holds where order_id=p_order_id
      and (store_id<>p_store_id or paid_at is not null)) then
    raise exception 'Paid or applied renewal requires review';
  end if;
  insert into public.ndjc_renewal_refund_guards(order_id,store_id) values(p_order_id,p_store_id)
    on conflict(order_id) do nothing;
  if not exists(select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id and store_id=p_store_id) then
    raise exception 'Order mismatch';
  end if;
  delete from public.ndjc_renewal_holds where order_id=p_order_id and store_id=p_store_id;
end $$;

-- A verified provider reversal is already a financial reversal. Never submit a refund.
-- Retain the guard even when an applied period cannot safely be rolled back.
create or replace function public.ndjc_handle_renewal_payment_reversal(p_order_id text, p_store_id text)
returns text language plpgsql security definer set search_path = '' as $$
declare receipt public.cloud_renewal_applications%rowtype;
begin
  if nullif(btrim(p_order_id),'') is null or nullif(btrim(p_store_id),'') is null then
    raise exception 'Order and store required';
  end if;
  perform 1 from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  select * into receipt from public.cloud_renewal_applications where order_id=p_order_id;
  if found and receipt.store_id<>p_store_id then raise exception 'Order mismatch'; end if;
  insert into public.ndjc_renewal_refund_guards(order_id,store_id) values(p_order_id,p_store_id)
    on conflict(order_id) do nothing;
  if not exists(select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id and store_id=p_store_id) then
    raise exception 'Order mismatch';
  end if;
  if receipt.order_id is null then
    delete from public.ndjc_renewal_holds where order_id=p_order_id and store_id=p_store_id;
    return 'blocked';
  end if;
  if receipt.reversed_at is not null then return 'reversed'; end if;
  begin
    perform public.ndjc_lock_renewal_refund(p_order_id,p_store_id);
    perform public.ndjc_complete_renewal_refund(p_order_id,p_store_id);
    return 'reversed';
  exception when raise_exception or unique_violation then
    return 'review';
  end;
end $$;
revoke all on function public.ndjc_close_unpaid_renewal(text,text),
  public.ndjc_handle_renewal_payment_reversal(text,text) from public, anon, authenticated;
grant execute on function public.ndjc_close_unpaid_renewal(text,text),
  public.ndjc_handle_renewal_payment_reversal(text,text) to service_role;
