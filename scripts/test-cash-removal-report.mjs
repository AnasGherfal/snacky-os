import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { buildCashRemovalReport, cashRemovalReportHref, groupCashRemovalRows, resolveCashRemovalRange, summarizeCashRemovalRows } from "../src/lib/cash-removal-report.ts";

const old={id:"old",collected_at:"2026-10-31T18:00:00.123456+00:00",machine_links:[{machine_id:"a"}]};
function pickup(id,time,amount,xy,prev=old,operator="n",machine="a") {
  const row={id,collected_at:time,counted_at:"2026-12-02T17:00:00Z",actual_cash_collected:amount,custody_status:amount===null?"removed":"counted",machine_id:machine,operator_id:operator,
    operator:{full_name:operator},counter:{full_name:"Anas"},machine_links:[{machine_id:machine,machine:{name:machine},expectation_metadata:{}}]};
  if(xy!==null)row.machine_links[0].expectation_metadata.manual_vms_group_comparison={
    start_collection_id:prev.id,end_collection_id:id,start_at:prev.collected_at,end_at:time,included_collection_ids:[id],
    source:"owner_entered_xy_vms",payment_scope:"cash_successful_only",quality:"provisional",vms_cash_lyd:xy,physical_cash_lyd:amount};
  return row;
}
test("default previous close includes first-day removals in local time; exact minutes do not cut fractional seconds",()=>{
  const now=new Date("2026-12-02T18:35:00Z");
  const r=resolveCashRemovalRange({},now);
  assert.equal(r.values.from_date,"2026-11-01");assert.equal(r.values.to_date,"2026-12-01");
  assert.equal(r.from,"2026-11-01T00:00:00+02:00");assert.equal(r.toExclusive,"2026-12-01T22:00:00.000Z");
  const custom=resolveCashRemovalRange({from_date:"2026-11-01",from_time:"06:30",to_date:"2026-12-01",to_time:"12:04",threshold:"100.01"},now);
  assert.equal(custom.toExclusive,"2026-12-01T10:05:00.000Z");assert.equal(custom.threshold,10001);
  assert.equal(resolveCashRemovalRange({from_date:"2026-02-30"},now).valid,false);
  assert.equal(resolveCashRemovalRange({from_date:"2026-12-02",to_date:"2026-12-01"},now).valid,false);
  assert.equal(resolveCashRemovalRange({from_time:"24:00"},now).valid,false);
});
test("shortfalls and overages offset across adjacent removals; missing figures are excluded",()=>{
  const a=pickup("a1","2026-11-22T09:00:00Z",905,1704,old,"Noury");
  const b=pickup("a2","2026-11-24T04:00:00Z",1365,1058,a,"Yamen");
  const c=pickup("a3","2026-11-25T08:00:00Z",100,null,b,"Yamen");
  const d=pickup("a4","2026-12-01T10:04:41.181442Z",0,0,c,"Noury");
  const rows=buildCashRemovalReport([d,b,c,a],[old]);
  const s=summarizeCashRemovalRows(rows);
  assert.equal(s.totalCash,237000);assert.equal(s.pairedCash,227000);assert.equal(s.xy,276200);
  assert.equal(s.net,-49200);assert.equal(s.shortages,79900);assert.equal(s.overages,30700);
  assert.equal(s.paired,3);assert.equal(s.unmatchedCash,10000);
  assert.equal(groupCashRemovalRows(rows,"machine")[0].net,-49200);
  assert.equal(groupCashRemovalRows(rows,"operator").find(x=>x.label==="Noury").net,-79900);
  assert.equal(rows.find(x=>x.id==="a4").xy,0);
});
test("stale, grouped, uncounted, inconsistent and wrong-scope snapshots are not paired",()=>{
  const a=pickup("a1","2026-11-02T06:00:00Z",100,90,old);
  const intervening=pickup("a2","2026-11-03T06:00:00Z",null,null,a);
  const stale=pickup("a3","2026-11-04T06:00:00Z",100,120,a);
  const wrong=pickup("a4","2026-11-05T06:00:00Z",50,50,stale);
  wrong.machine_links[0].expectation_metadata.manual_vms_group_comparison.payment_scope="all";
  const grouped=pickup("a5","2026-11-06T06:00:00Z",200,200,wrong);
  grouped.machine_links.push({machine_id:"b"});
  const changed=pickup("a6","2026-11-07T06:00:00Z",90,90,grouped);
  changed.machine_links[0].expectation_metadata.manual_vms_group_comparison.physical_cash_lyd=100;
  const rows=buildCashRemovalReport([a,intervening,stale,wrong,grouped,changed],[old]);
  assert.deepEqual(rows.map(r=>r.status),["paired","uncounted","stale_xy","stale_xy","grouped","stale_xy"]);
  assert.equal(summarizeCashRemovalRows(rows).totalCash,54000);assert.equal(summarizeCashRemovalRows(rows).paired,1);
  assert.throws(()=>buildCashRemovalReport([a,a],[old]),/Duplicate/);
});
test("timestamp equality handles equivalent offsets and preserves fractional identity",()=>{
  const a=pickup("a1","2026-11-01T10:00:00.123456Z",100,100,old);
  a.machine_links[0].expectation_metadata.manual_vms_group_comparison.end_at="2026-11-01T12:00:00.123456+02:00";
  assert.equal(buildCashRemovalReport([a],[old])[0].status,"paired");
  a.machine_links[0].expectation_metadata.manual_vms_group_comparison.end_at="2026-11-01T12:00:00.123457+02:00";
  assert.equal(buildCashRemovalReport([a],[old])[0].status,"stale_xy");
});
test("read-only report requires financial access and retains safe report filters",()=>{
  const page=readFileSync("src/app/cash-collections/report/page.tsx","utf8");
  assert.match(page,/!canViewFinancials\(context\)/);
  assert.match(page,/\.gte\("collected_at",from\)\.lt\("collected_at",to\)/);
  assert.match(page,/\.lt\("collected_at",from\)/);
  assert.match(page,/Counted by/);
  assert.doesNotMatch(page,/\.insert\(|\.update\(|\.delete\(/);
  assert.equal(cashRemovalReportHref({from_date:"2026-11-01",to_date:"2026-12-01",to_time:"12:04",next:"https://example.com"}),"/cash-collections/report?from_date=2026-11-01&to_date=2026-12-01&to_time=12%3A04");
});
