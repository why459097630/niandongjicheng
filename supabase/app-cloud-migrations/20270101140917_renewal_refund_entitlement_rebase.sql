-- Target: app-cloud-us. The Web database does not contain cloud entitlements.
alter table public.cloud_renewal_applications
  add column if not exists effective_at timestamptz,
  add column if not exists rebase_history jsonb not null default '[]'::jsonb;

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
  if exists(select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id)
    then raise exception 'Renewal blocked for refund'; end if;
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
    renewal_start_at,previous_service_end_at,previous_delete_at,previous_status,previous_write_allowed,effective_at)
    values(p_order_id,p_store_id,p_renew_id,ending,deletion,starting,s.service_end_at,s.delete_at,s.service_status,s.is_write_allowed,t);
  delete from public.ndjc_renewal_holds where order_id=p_order_id and store_id=p_store_id;
  delete from public.ndjc_cleanup_claims where store_id=p_store_id;
  return query select ending,deletion;
end $$;

-- Build and validate a replay of the remaining receipts while the store is locked.
-- Legacy receipts without an effective time can only be replayed when the new
-- previous expiry is at least their recorded application time.
create or replace function public.ndjc_plan_renewal_refund(p_order_id text, p_store_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; target public.cloud_renewal_applications%rowtype;
  next_row public.cloud_renewal_applications%rowtype;
  old_end timestamptz; new_end timestamptz; new_delete timestamptz;
  prior_status text; prior_write boolean; effective timestamptz; new_start timestamptz;
  n integer; days integer; steps jsonb := '[]'::jsonb; total integer := 0;
begin
  select * into s from public.stores where store_id=p_store_id for update;
  if not found or s.service_status='deleted' then raise exception 'Store unavailable'; end if;
  select * into target from public.cloud_renewal_applications where order_id=p_order_id;
  if not found or target.store_id<>p_store_id or target.reversed_at is not null
    or target.previous_status is null or target.previous_write_allowed is null
    or target.renewal_start_at is null or target.service_end_at is null
    or target.renew_id is null or target.renew_id not in ('30d','90d','180d')
    or target.service_end_at is distinct from target.renewal_start_at +
      (case target.renew_id when '30d' then 30 when '90d' then 90 else 180 end) * interval '24 hours'
    or exists(select 1 from public.ndjc_cleanup_claims where store_id=p_store_id)
    or exists(select 1 from public.ndjc_renewal_holds where store_id=p_store_id and order_id<>p_order_id)
    then raise exception 'Renewal requires review'; end if;
  old_end := target.service_end_at;
  new_end := target.previous_service_end_at;
  new_delete := target.previous_delete_at;
  prior_status := target.previous_status;
  prior_write := target.previous_write_allowed;
  while old_end is distinct from s.service_end_at loop
    total := total + 1;
    if total > 1000 then raise exception 'Renewal chain too long'; end if;
    select count(*) into n from public.cloud_renewal_applications
      where store_id=p_store_id and previous_service_end_at=old_end and reversed_at is null;
    if n<>1 then raise exception 'Renewal chain ambiguous'; end if;
    select * into next_row from public.cloud_renewal_applications
      where store_id=p_store_id and previous_service_end_at=old_end and reversed_at is null;
    days := case next_row.renew_id when '30d' then 30 when '90d' then 90 when '180d' then 180 else null end;
    if days is null or next_row.renewal_start_at is null
      or next_row.renewal_start_at < old_end
      or next_row.service_end_at is distinct from next_row.renewal_start_at + days * interval '24 hours'
      or next_row.service_end_at <= old_end or next_row.order_id=p_order_id
      then raise exception 'Renewal chain invalid'; end if;
    effective := next_row.effective_at;
    if effective is null then
      if next_row.renewal_start_at > old_end then
        effective := next_row.renewal_start_at;
      elsif next_row.applied_at is not null and new_end >= next_row.applied_at then
        effective := next_row.applied_at;
      else
        raise exception 'Legacy renewal time requires review';
      end if;
    end if;
    new_start := greatest(coalesce(new_end,effective),effective);
    steps := steps || jsonb_build_array(jsonb_build_object(
      'order_id',next_row.order_id,'previous_service_end_at',new_end,'previous_delete_at',new_delete,
      'previous_status',case when new_end <= effective then 'read_only' else prior_status end,
      'previous_write_allowed',case when new_end <= effective then false else prior_write end,
      'renewal_start_at',new_start,'service_end_at',new_start + days * interval '24 hours',
      'delete_at',new_start + days * interval '24 hours' + interval '336 hours'));
    old_end := next_row.service_end_at;
    new_end := new_start + days * interval '24 hours';
    new_delete := new_end + interval '336 hours';
    prior_status := 'active'; prior_write := true;
  end loop;
  return jsonb_build_object('steps',steps,'service_end_at',new_end,'delete_at',new_delete,
    'status',case when new_end <= clock_timestamp() then 'read_only' else prior_status end,
    'write_allowed',case when new_end <= clock_timestamp() then false else prior_write end);
end $$;

create or replace function public.ndjc_lock_renewal_refund(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.cloud_renewal_applications%rowtype;
begin
  if nullif(btrim(p_order_id),'') is null or nullif(btrim(p_store_id),'') is null then
    raise exception 'Order and store required'; end if;
  perform 1 from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  if exists(select 1 from public.ndjc_renewal_reversal_locks where order_id=p_order_id and store_id=p_store_id) then return; end if;
  if exists(select 1 from public.ndjc_renewal_reversal_locks where store_id=p_store_id) then
    raise exception 'Another refund is in progress'; end if;
  select * into r from public.cloud_renewal_applications where order_id=p_order_id;
  if not found then perform public.ndjc_prepare_renewal_refund(p_order_id,p_store_id); return; end if;
  if r.store_id<>p_store_id then raise exception 'Order mismatch'; end if;
  if r.reversed_at is not null and exists(select 1 from public.ndjc_renewal_refund_guards
    where order_id=p_order_id and store_id=p_store_id) then return; end if;
  perform public.ndjc_plan_renewal_refund(p_order_id,p_store_id);
  insert into public.ndjc_renewal_refund_guards(order_id,store_id) values(p_order_id,p_store_id)
    on conflict(order_id) do nothing;
  if not exists(select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id and store_id=p_store_id)
    then raise exception 'Order mismatch'; end if;
  insert into public.ndjc_renewal_reversal_locks(order_id,store_id) values(p_order_id,p_store_id);
end $$;

create or replace function public.ndjc_complete_renewal_refund(p_order_id text, p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.cloud_renewal_applications%rowtype; plan jsonb; step jsonb;
begin
  perform 1 from public.stores where store_id=p_store_id for update;
  if not found then raise exception 'Store missing'; end if;
  select * into r from public.cloud_renewal_applications where order_id=p_order_id;
  if not found then perform public.ndjc_finish_renewal_refund(p_order_id,p_store_id); return; end if;
  if r.store_id<>p_store_id then raise exception 'Order mismatch'; end if;
  if r.reversed_at is not null then return; end if;
  if not exists(select 1 from public.ndjc_renewal_reversal_locks where order_id=p_order_id and store_id=p_store_id)
    or not exists(select 1 from public.ndjc_renewal_refund_guards where order_id=p_order_id and store_id=p_store_id)
    then raise exception 'Refund lock missing'; end if;
  plan := public.ndjc_plan_renewal_refund(p_order_id,p_store_id);
  for step in select value from jsonb_array_elements(plan->'steps') loop
    update public.cloud_renewal_applications a set
      rebase_history=coalesce(a.rebase_history,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'refunded_order_id',p_order_id,'at',clock_timestamp(),'previous_service_end_at',a.previous_service_end_at,
        'previous_delete_at',a.previous_delete_at,'previous_status',a.previous_status,
        'previous_write_allowed',a.previous_write_allowed,'renewal_start_at',a.renewal_start_at,
        'service_end_at',a.service_end_at,'delete_at',a.delete_at)),
      previous_service_end_at=(step->>'previous_service_end_at')::timestamptz,
      previous_delete_at=(step->>'previous_delete_at')::timestamptz,
      previous_status=step->>'previous_status',previous_write_allowed=(step->>'previous_write_allowed')::boolean,
      renewal_start_at=(step->>'renewal_start_at')::timestamptz,
      service_end_at=(step->>'service_end_at')::timestamptz,delete_at=(step->>'delete_at')::timestamptz
      where a.order_id=step->>'order_id' and a.store_id=p_store_id and a.reversed_at is null;
    if not found then raise exception 'Renewal changed'; end if;
  end loop;
  update public.stores set service_end_at=(plan->>'service_end_at')::timestamptz,
    delete_at=(plan->>'delete_at')::timestamptz,service_status=plan->>'status',
    is_write_allowed=(plan->>'write_allowed')::boolean where store_id=p_store_id;
  update public.cloud_renewal_applications set reversed_at=clock_timestamp() where order_id=p_order_id;
  delete from public.ndjc_renewal_reversal_locks where order_id=p_order_id and store_id=p_store_id;
  delete from public.ndjc_renewal_holds where order_id=p_order_id and store_id=p_store_id;
end $$;

revoke all on function public.ndjc_plan_renewal_refund(text,text),
  public.ndjc_lock_renewal_refund(text,text),public.ndjc_complete_renewal_refund(text,text),
  public.apply_cloud_renewal(text,text,text) from public,anon,authenticated;
grant execute on function public.ndjc_plan_renewal_refund(text,text),
  public.ndjc_lock_renewal_refund(text,text),public.ndjc_complete_renewal_refund(text,text),
  public.apply_cloud_renewal(text,text,text) to service_role;
