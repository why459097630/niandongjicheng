-- Serialize completion callbacks and release the pool slot in the same transaction.
create or replace function public.ndjc_finalize_firebase_allocation(p_store_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  allocation public.firebase_app_allocations%rowtype;
  pool public.firebase_project_pool%rowtype;
  next_count integer;
begin
  if nullif(btrim(p_store_id), '') is null then raise exception 'Store ID required'; end if;
  select * into allocation from public.firebase_app_allocations where store_id = p_store_id for update;
  if not found or allocation.allocation_status = 'deleted' then return; end if;
  select * into pool from public.firebase_project_pool
    where project_id = allocation.firebase_project_id for update;
  if not found then raise exception 'Firebase project pool missing'; end if;
  next_count := greatest(pool.active_count - 1, 0);
  update public.firebase_project_pool set active_count = next_count,
    status = case when next_count >= pool.app_limit then 'full' else 'active' end
    where project_id = pool.project_id;
  update public.firebase_app_allocations set allocation_status = 'deleted',
    released_at = now(), firebase_deleted_at = now() where store_id = p_store_id;
end;
$$;
revoke all on function public.ndjc_finalize_firebase_allocation(text) from public, anon, authenticated;
grant execute on function public.ndjc_finalize_firebase_allocation(text) to service_role;
