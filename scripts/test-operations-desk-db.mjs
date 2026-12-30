import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
try {
  await db.exec(`
create role anon;create role authenticated;create role service_role bypassrls;
create table products(id uuid,current_cost_price_lyd numeric,current_selling_price_lyd numeric);create table latest_vms_stock_by_slot(machine_id uuid,product_id uuid,current_qty int,source_provider text);create table profiles(id uuid primary key,role text,active_status text,full_name text,team_member_id uuid,created_at timestamp);
create table machines(id uuid primary key,vms_machine_id text,name text,status text,location_id uuid,refill_open_days int[],vms_online_status text,last_vms_status_at timestamptz);
create table issues(id uuid primary key default gen_random_uuid(),machine_id uuid,location_id uuid,issue_type text,priority text,description text,next_action text,assigned_to uuid,archived_at timestamptz,is_practice boolean default false,is_historical boolean default false,status text default 'open',created_at timestamptz default '2026-12-30T09:10:00Z',resolved_at timestamptz,field_completed_at timestamptz,is_waiting boolean default false);
create table smart_route_machine_context(machine_id uuid,location_type text);
create table xy_stock_activity_site_overrides(machine_id uuid,excluded_dates date[],pause_through date,min_window_hours int,min_expected_units int);
create table vms_transactions_raw(mapped_machine_id uuid, mapped_product_id uuid,payment_time timestamptz,delivery_time timestamptz,transaction_status text,import_batch_id uuid);
create table vms_import_batches(id uuid,status text,deleted_at timestamptz);
create table vms_machine_status_snapshots(machine_id uuid,captured_at timestamptz,network_status text);
create table xy_pending_slot_changes(id uuid,slot_code text,updated_at timestamptz,machine_id uuid,status text,verified_at timestamptz);
create table xy_stop_quantity_syncs(like xy_pending_slot_changes);
create function snacky_xy_stock_activity_history(int) returns table(machine_id uuid,last_observed_at timestamptz,recent_slots int,recent_stocked_slots int,last_decrease_at timestamptz,hourly jsonb) language sql as $$select null::uuid,now(),0,0,now(),null::jsonb$$;
create table notifications(user_id uuid,type text,title text,message text,title_ar text,message_ar text,action_url text,event_key text unique);
insert into machines select gen_random_uuid(),'1','a','active',null,array[1],'0',now();
insert into profiles select gen_random_uuid(),'crm','active','Ahed Mihat',gen_random_uuid(),now();
insert into smart_route_machine_context select id,'school' from machines;
grant all on all tables in schema public to service_role;
grant usage on schema public to service_role,anon,authenticated;
`);
  await db.exec(
    fs.readFileSync(
      "supabase/migrations/20261230000100_operations_desk.sql",
      "utf8",
    ),
  );
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    for (const q of [
      "select * from ops_inputs()",
      "select * from ops_state",
      "select ops_publish(now(),null,null)",
    ])
      await assert.rejects(db.exec(q), /permission denied/);
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  let e = (await db.query("select ops_inputs() e")).rows[0].e;
  const send = (minute, signal, group = []) =>
    db.query("select ops_publish($1,$2,$3)", [
      "2026-12-30T09:" + minute + ":00Z",
      JSON.stringify([{ evidence: e, hours: {}, assessment: { signal } }]),
      group,
    ]);
  await send("00", "offline", [e.id, crypto.randomUUID()]);
  await send("04", "offline");
  assert.equal((await db.query("select * from issues")).rows.length, 0);
  await send("05", "normal");
  await send("10", "offline");
  await send("20", "offline");
  await send("15", "normal");
  assert.equal((await db.query("select * from issues")).rows.length, 1);
  assert.equal((await db.query("select * from notifications")).rows.length, 2);
  await db.exec("update issues set field_completed_at=now()");
  await send("30", "normal");
  await send("40", "normal");
  assert.equal((await db.query("select * from notifications")).rows.length, 3);
  await db.exec(
    "insert into ops_service(machines,category,provider,due,payment,responsible,editor) select array[m.id],'internet','test','2026-12-29','unknown',p.id,p.id from profiles p,machines m",
  );
  await db.exec(
    "insert into issues(machine_id,issue_type,created_at) select id,'machine_unavailable','2026-12-30T09:42:00Z' from machines",
  );
  await send("50", "normal");
  await send("55", "normal");
  assert.equal(
    (
      await db.query(
        "select * from notifications where event_key like '%due:%'",
      )
    ).rows.length,
    1,
  );
  assert.equal(
    (await db.query("select * from ops_event where kind='repeat'")).rows.length,
    1,
  );
  console.log("DB OK");
} catch (e) {
  console.log(e.message, e.where, e.detail, e.position);
  process.exitCode = 1;
}
await db.close();
