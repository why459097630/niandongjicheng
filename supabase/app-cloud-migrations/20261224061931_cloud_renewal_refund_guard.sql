-- Apply to app-cloud-us only. The store row lock serializes refund preparation
-- with apply_cloud_renewal. Keep the guard after a refund to prevent replays.
create table if not exists public.ndjc_renewal_refund_guards (
  order_id text primary key,
  store_id text not null,
  created_at timestamptz not null default now()
);
alter table public.ndjc_renewal_refund_guards enable row level security;
revoke all on public.ndjc_renewal_refund_guards from public, anon, authenticated;
grant select on public.ndjc_renewal_refund_guards to service_role;

create or replace function public.ndjc_prepare_renewal_refund(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if nullif(btrim(p_order_id), '') is null or nullif(btrim(p_store_id), '') is null then
    raise exception 'Order and store are required';
  end if;
  perform 1 from public.stores where store_id = p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  if exists (select 1 from public.cloud_renewal_applications where order_id = p_order_id) then
    raise exception 'Renewal already applied';
  end if;
  insert into public.ndjc_renewal_refund_guards(order_id, store_id)
    values (p_order_id, p_store_id) on conflict (order_id) do nothing;
  if not exists (select 1 from public.ndjc_renewal_refund_guards
    where order_id = p_order_id and store_id = p_store_id) then
    raise exception 'Order mismatch';
  end if;
end;
$$;

create or replace function public.ndjc_block_refunded_renewal()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.stores where store_id = new.store_id for update;
  if exists (select 1 from public.ndjc_renewal_refund_guards where order_id = new.order_id) then
    raise exception 'Renewal blocked for refund';
  end if;
  return new;
end;
$$;

drop trigger if exists ndjc_guard_renewal_application on public.cloud_renewal_applications;
create trigger ndjc_guard_renewal_application before insert on public.cloud_renewal_applications
  for each row execute function public.ndjc_block_refunded_renewal();
drop trigger if exists ndjc_guard_renewal_hold on public.ndjc_renewal_holds;
create trigger ndjc_guard_renewal_hold before insert on public.ndjc_renewal_holds
  for each row execute function public.ndjc_block_refunded_renewal();

create or replace function public.ndjc_finish_renewal_refund(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.stores where store_id = p_store_id for update;
  if not exists (select 1 from public.ndjc_renewal_refund_guards
    where order_id = p_order_id and store_id = p_store_id) then
    raise exception 'Refund guard missing';
  end if;
  if exists (select 1 from public.cloud_renewal_applications where order_id = p_order_id) then
    raise exception 'Renewal already applied';
  end if;
  delete from public.ndjc_renewal_holds where order_id = p_order_id and store_id = p_store_id;
end;
$$;

revoke all on function public.ndjc_prepare_renewal_refund(text, text) from public, anon, authenticated;
revoke all on function public.ndjc_finish_renewal_refund(text, text) from public, anon, authenticated;
revoke all on function public.ndjc_block_refunded_renewal() from public, anon, authenticated;
grant execute on function public.ndjc_prepare_renewal_refund(text, text) to service_role;
grant execute on function public.ndjc_finish_renewal_refund(text, text) to service_role;
