import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
after(async () => db.close());
await db.exec("create table public.web_stripe_orders (id uuid primary key, status text);");
const migration = await readFile(new URL("../../supabase/migrations/20261224163630_web_payment_capture_recovery.sql", import.meta.url), "utf8");
await db.exec(migration);
test("旧订单不自动进入扣款恢复，只有记录过尝试的订单可被索引", async () => {
  await db.exec("insert into public.web_stripe_orders(id,status) values ('11111111-1111-4111-8111-111111111111','checkout_created')");
  const { rows } = await db.query("select capture_attempted_at, next_capture_check_at from public.web_stripe_orders");
  assert.deepEqual(rows[0], { capture_attempted_at: null, next_capture_check_at: null });
  const index = await db.query("select indexdef from pg_indexes where indexname='web_orders_capture_recovery_idx'");
  assert.match(index.rows[0].indexdef, /capture_attempted_at IS NOT NULL/i);
});
