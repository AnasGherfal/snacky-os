import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { visitReminders, openMinutes } from "../src/lib/visit-reminders.ts";

const today="2026-12-26", now=Date.parse("2026-12-26T10:00:00+02:00");
const stop=(minutes,status="in_progress",id="mall")=>({id,status,arrived_at:new Date(now-minutes*60000).toISOString()});
const route=(stops,fields={})=>({id:"r",status:"in_progress",operator_id:"operator",route_date:today,route_stops:stops,...fields});
const review=(rows,role="operator")=>visitReminders(rows,role,today,now);

test("an open visit first prompts its operator, then appears in management review",()=>{
  for(const [minutes,operator,admin] of [[29,0,0],[30,1,0],[59,1,0],[60,1,1]]){
    const rows=[route([stop(minutes)])];
    assert.equal(review(rows).length,operator);
    assert.equal(review(rows,"admin").length,admin);
  }
  assert.equal(openMinutes("arrived","2026-12-26T09:30:00+02:00",now),30);
  for(const value of [null,"","bad","2026-12-26","2026-12-26T09:00:00","2026-12-26T12:30:00Z"]) {
    assert.equal(openMinutes("arrived",value,now),null);
  }
});

test("no false open visits from warehouse pickup, disabled routes or incomplete evidence",()=>{
  for(const status of ["pending","picked","skipped","completed","canceled","unknown"]){
    assert.equal(openMinutes(status,stop(180).arrived_at,now),null);
  }
  for(const fields of [{status:"completed"},{status:"cancelled"},{status:"draft"},{operator_id:null},
    {route_date:"2026-12-27"},{route_date:"2026-02-30"},{route_date:null},{route_stops:[]},{route_stops:null}]){
    assert.deepEqual(review([route([stop(90)],fields)]),[]);
  }
});

test("a multi-stop route has one reminder, preserves stop order, and links to its oldest open visit",()=>{
  const r=route([stop(70),stop(120,"refilling","khalij"),stop(190,"completed","school")]);
  const before=structuredClone(r);
  const cards=review([r,r],"admin");
  assert.equal(cards.length,1);
  assert.equal(cards[0].stop.id,"khalij");
  assert.equal(cards[0].minutes,120);
  assert.deepEqual(r,before);
});

test("bag review is separate from elapsed time, partial pickup and overdue assignment",()=>{
  const stops=[stop(70,"completed"),stop(1,"skipped","school")];
  assert.equal(review([route(stops)])[0].kind,"returns");
  assert.deepEqual(review([route([...stops,stop(70,"pending","gym")])]),[]);
  const past=route([],{route_date:"2026-12-25",id:"earlier",status:"assigned"});
  assert.deepEqual(review([route(stops),past]).map(r=>r.kind),["overdue","returns"]);
  assert.equal(review([route([stop(91)],{route_date:"2026-12-25"})])[0].kind,"visit");
});

test("both dashboard query shapes filter open status before any row cap and guard incomplete counts",()=>{
  const source=readFileSync("src/app/dashboard/page.tsx","utf8");
  const query=source.slice(source.indexOf("async function loadRouteRows("),source.indexOf("async function loadIssueRows("));
  assert.equal(query.split('.in("status", [...ROUTE_PENDING_STATUSES])').length,3);
  assert.doesNotMatch(query,/\.limit\(80\)/);
  assert.match(source,/routeRows.count !== routeRows.data.length/);
  assert.match(source,/data.canManageMachineQuantityUpdates && !routesUnavailable/);
  const panel=readFileSync("src/components/VisitReminders.tsx","utf8");
  assert.doesNotMatch(panel,/\.update\(|\.insert\(|\.rpc\(|\.delete\(|\/stops\/|\?start=1/);
});
