-- New applications preserve the previous state for a safe, unused-period reversal.
alter table public.cloud_renewal_applications
  add column if not exists renewal_start_at timestamptz,
  add column if not exists previous_service_end_at timestamptz,
  add column if not exists previous_delete_at timestamptz,
  add column if not exists previous_status text,
  add column if not exists previous_write_allowed boolean,
  add column if not exists reversed_at timestamptz;

create table if not exists public.ndjc_renewal_reversal_locks (
  order_id text primary key,
  store_id text not null unique,
  created_at timestamptz not null default now()
);
alter table public.ndjc_renewal_reversal_locks enable row level security;
revoke all on public.ndjc_renewal_reversal_locks from public, anon, authenticated;
grant select on public.ndjc_renewal_reversal_locks to service_role;

create or replace function public.apply_cloud_renewal(p_order_id text, p_store_id text, p_renew_id text)
returns table(service_end_at timestamptz, delete_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; receipt public.cloud_renewal_applications%rowtype;
  days integer; t timestamptz; starting timestamptz; ending timestamptz; deletion timestamptz;
begin
  days := case p_renew_id when '30d' then 30 when '90d' then 90 when '180d' then 180 else null end;
  if days is null or nullif(btrim(p_order_id),'') is null then raise exception 'Invalid renewal'; end if;
  select * into s from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  select * into receipt from public.cloud_renewal_applications where order_id=p_order_id;
  if found then
    if receipt.store_id <> p_store_id or receipt.renew_id <> p_renew_id or receipt.reversed_at is not null
      then raise exception 'Order mismatch or reversed'; end if;
    return query select receipt.service_end_at, receipt.delete_at; return;
  end if;
  if exists(select 1 from public.ndjc_renewal_reversal_locks where store_id=p_store_id)
    then raise exception 'Refund verification in progress'; end if;
  t := coalesce((select paid_at from public.ndjc_renewal_holds
    where order_id=p_order_id and store_id=p_store_id),clock_timestamp());
  if s.service_status='deleted' or exists(select 1 from public.ndjc_cleanup_claims where store_id=p_store_id)
    or (s.delete_at <= t and not exists(select 1 from public.ndjc_renewal_holds
      where order_id=p_order_id and store_id=p_store_id)) then raise exception 'Store cannot be renewed'; end if;
  starting := greatest(coalesce(s.service_end_at,t),t);
  ending := starting + days * interval '24 hours';
  deletion := ending + interval '336 hours';
  update public.stores set service_status='active',is_write_allowed=true,
    service_end_at=ending,delete_at=deletion where store_id=p_store_id;
  insert into public.cloud_renewal_applications(order_id,store_id,renew_id,service_end_at,delete_at,
    renewal_start_at,previous_service_end_at,previous_delete_at,previous_status,previous_write_allowed)
    values(p_order_id,p_store_id,p_renew_id,ending,deletion,starting,s.service_end_at,s.delete_at,s.service_status,s.is_write_allowed);
  delete from public.ndjc_renewal_holds where order_id=p_order_id and store_id=p_store_id;
  delete from public.ndjc_cleanup_claims where store_id=p_store_id;
  return query select ending,deletion;
end $$;

-- Lock before contacting the provider. A paid period can be reversed only before
-- it starts, with a complete snapshot and no subsequent entitlement changes.
create or replace function public.ndjc_lock_renewal_refund(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; r public.cloud_renewal_applications%rowtype;
begin
  select * into s from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  if exists(select 1 from public.ndjc_renewal_reversal_locks where order_id=p_order_id and store_id=p_store_id) then return; end if;
  select * into r from public.cloud_renewal_applications where order_id=p_order_id;
  if not found then
    perform public.ndjc_prepare_renewal_refund(p_order_id,p_store_id);
    return;
  end if;
  if r.store_id=p_store_id and r.reversed_at is not null and exists(
    select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id and store_id=p_store_id) then return; end if;
  if r.store_id <> p_store_id or r.reversed_at is not null or r.renewal_start_at is null
    or r.previous_status is null or r.previous_write_allowed is null
    or r.renewal_start_at <= clock_timestamp()
    or exists(select 1 from public.ndjc_cleanup_claims where store_id=p_store_id)
    or s.service_end_at is distinct from r.service_end_at
    or exists(select 1 from public.cloud_renewal_applications a where a.store_id=p_store_id
      and a.order_id<>p_order_id and a.applied_at >= r.applied_at and a.reversed_at is null)
    or exists(select 1 from public.ndjc_renewal_holds where store_id=p_store_id and order_id<>p_order_id)
    then raise exception 'Renewal requires manual review'; end if;
  insert into public.ndjc_renewal_refund_guards(order_id,store_id) values(p_order_id,p_store_id)
    on conflict(order_id) do nothing;
  insert into public.ndjc_renewal_reversal_locks(order_id,store_id) values(p_order_id,p_store_id);
end $$;

create or replace function public.ndjc_complete_renewal_refund(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; r public.cloud_renewal_applications%rowtype;
begin
  select * into s from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  select * into r from public.cloud_renewal_applications where order_id=p_order_id;
  if not found then
    perform public.ndjc_finish_renewal_refund(p_order_id,p_store_id); return;
  end if;
  if r.store_id <> p_store_id then raise exception 'Order mismatch'; end if;
  if r.reversed_at is not null then return; end if;
  if not exists(select 1 from public.ndjc_renewal_reversal_locks where order_id=p_order_id and store_id=p_store_id)
    or not exists(select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id and store_id=p_store_id)
    or r.renewal_start_at <= clock_timestamp()
    or s.service_end_at is distinct from r.service_end_at
    or r.previous_status is null or r.previous_write_allowed is null
    then raise exception 'Renewal reversal requires review'; end if;
  update public.stores set service_end_at=r.previous_service_end_at,delete_at=r.previous_delete_at,
    service_status=case when r.previous_service_end_at <= clock_timestamp() then 'read_only' else r.previous_status end,
    is_write_allowed=case when r.previous_service_end_at <= clock_timestamp() then false else r.previous_write_allowed end
    where store_id=p_store_id;
  update public.cloud_renewal_applications set reversed_at=clock_timestamp() where order_id=p_order_id;
  delete from public.ndjc_renewal_reversal_locks where order_id=p_order_id and store_id=p_store_id;
  delete from public.ndjc_renewal_holds where order_id=p_order_id and store_id=p_store_id;
end $$;

revoke all on function public.ndjc_lock_renewal_refund(text,text),
  public.ndjc_complete_renewal_refund(text,text) from public, anon, authenticated;
grant execute on function public.ndjc_lock_renewal_refund(text,text),
  public.ndjc_complete_renewal_refund(text,text) to service_role;

-- Serialize all new holds and applications with a pending reversal.
create or replace function public.ndjc_block_refunded_renewal()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.stores where store_id=new.store_id for update;
  if exists(select 1 from public.ndjc_renewal_refund_guards where order_id=new.order_id)
    or exists(select 1 from public.ndjc_renewal_reversal_locks where store_id=new.store_id) then
    raise exception 'Renewal blocked for refund';
  end if;
  return new;
end $$;
revoke all on function public.ndjc_block_refunded_renewal() from public, anon, authenticated;

-- Cleanup must not claim a store while its entitlement is being reversed.
create or replace function public.ndjc_claim_cleanup(p_limit integer)
returns setof text language plpgsql security definer set search_path = '' as $$
declare sid text;
begin
  perform public.sync_store_lifecycle();
  update public.stores set delete_at=now() where store_id ~ '^store_[0-9]+$'
    and service_status='read_only' and service_end_at is null and delete_at is null
    and created_at < now() - interval '1 hour'
    and not exists(select 1 from public.ndjc_generation_reservations r where r.store_id=stores.store_id);
  for sid in select s.store_id from public.stores s
    where s.service_status <> 'deleted' and s.delete_at <= now()
      and not exists(select 1 from public.ndjc_renewal_holds h where h.store_id=s.store_id)
      and not exists(select 1 from public.ndjc_renewal_reversal_locks l where l.store_id=s.store_id)
    order by s.delete_at limit greatest(1,least(coalesce(p_limit,10),50)) for update skip locked
  loop
    insert into public.ndjc_cleanup_claims(store_id) values(sid) on conflict do nothing;
    return next sid;
  end loop;
end $$;
