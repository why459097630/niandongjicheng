import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("Firebase completion releases a slot once and rolls back if the pool is missing", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.firebase_app_allocations (
        store_id text primary key, firebase_project_id text, allocation_status text,
        released_at timestamptz, firebase_deleted_at timestamptz
      );
      create table public.firebase_project_pool (
        project_id text primary key, active_count integer, app_limit integer, status text
      );
      insert into public.firebase_app_allocations values ('store_1','project_1','cleanup_queued',null,null),
        ('store_2','missing','cleanup_queued',null,null);
      insert into public.firebase_project_pool values ('project_1',2,2,'full');
    `);
    await db.exec(await readFile(new URL("../../supabase/migrations/20261224190000_finalize_firebase_allocation_atomically.sql", import.meta.url), "utf8"));
    const query = async sql => (await db.query(sql)).rows;
    await query("select public.ndjc_finalize_firebase_allocation('store_1')");
    await query("select public.ndjc_finalize_firebase_allocation('store_1')");
    assert.equal((await query("select active_count from public.firebase_project_pool"))[0].active_count, 1);
    assert.equal((await query("select allocation_status from public.firebase_app_allocations where store_id='store_1'"))[0].allocation_status, "deleted");
    await assert.rejects(query("select public.ndjc_finalize_firebase_allocation('store_2')"));
    assert.equal((await query("select allocation_status from public.firebase_app_allocations where store_id='store_2'"))[0].allocation_status, "cleanup_queued");
    assert.deepEqual((await query("select has_function_privilege('anon','public.ndjc_finalize_firebase_allocation(text)','execute') as anon, has_function_privilege('service_role','public.ndjc_finalize_firebase_allocation(text)','execute') as service"))[0], { anon: false, service: true });
  } finally { await db.close(); }
});
