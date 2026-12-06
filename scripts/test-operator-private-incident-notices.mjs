import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const sql = fs.readFileSync(new URL("../supabase/migrations/20261205215407_operator_private_incident_notifications.sql", import.meta.url), "utf8");

test("incident notifications use existing private source and recipient authorization", () => {
  assert.match(sql, /when 'incident' then/);
  assert.match(sql, /snacky_notice_private\.member_user\(i\.operator_id\)/);
  assert.match(sql, /snacky_notice_private\.eligible\(n\)/);
  assert.match(sql, /revoke all on function snacky_notice_private\.incident_notice\(uuid,text\) from public,anon,authenticated,service_role/);
  assert.match(sql, /security definer set search_path=''/i);
  assert.match(sql, /s\.user_id=u and s\.is_active/);
});

test("incident notices are deduplicated and do not reveal incident details on lock screens", () => {
  assert.match(sql, /operator_incident_v1:/);
  assert.match(sql, /on conflict\(event_key\) where event_key is not null do nothing/);
  assert.match(sql, /'Open Snacky OS to review your personal performance record\.'/);
  const insert = sql.slice(sql.indexOf("insert into public.notifications"),sql.indexOf("returning id into nid"));
  assert.doesNotMatch(insert, /i\.description|i\.deduction_amount_lyd|i\.notes/);
  assert.match(sql, /values\(u,'operator_incident_'\|\|p_event/);
});

test("only new incidents and material changes generate notifications", () => {
  assert.match(sql, /if tg_op='INSERT' then/);
  assert.match(sql, /new\.status,new\.deduction_amount_lyd,new\.description,new\.severity/);
  assert.match(sql, /is distinct from/);
  assert.match(sql, /after insert or update on public\.operator_incidents/);
  assert.doesNotMatch(sql, /update public\.operator_incidents|insert into public\.financial_transactions/i);
});
