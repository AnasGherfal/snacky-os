import test from "node:test";
import assert from "node:assert/strict";
import { serviceTargets, tripoliClock, scheduleStatus, stockReview, serviceAlertKinds } from "../src/lib/service-outcomes.ts";
const school=serviceTargets[0];
test("Tripoli dates and deadlines are independent of server time zone",()=>{
 assert.equal(tripoliClock(new Date("2026-12-13T22:30:00Z")).day,"2026-12-14");
 assert.equal(scheduleStatus(school,new Date("2026-12-14T04:15:00Z"),[]),"due_soon");
 assert.equal(scheduleStatus(school,new Date("2026-12-14T05:01:00Z"),[]),"deadline_passed");
 assert.equal(scheduleStatus(school,new Date("2026-12-13T05:01:00Z"),[]),"not_scheduled");
});
test("Skipped stops and previous-day completion never satisfy today's deadline",()=>{
 const now=new Date("2026-12-14T07:00:00Z");
 assert.equal(scheduleStatus(school,now,[{route_id:"a",status:"skipped",completed_at:"2026-12-14T04:00:00Z"},{route_id:"b",status:"completed",completed_at:"2026-12-13T04:00:00Z"}]),"deadline_passed");
 assert.equal(scheduleStatus(school,now,[{route_id:"c",status:"completed",completed_at:"2026-12-14T04:55:00Z"}]),"recorded_on_time");
 assert.equal(scheduleStatus(school,now,[{route_id:"d",status:"completed",completed_at:"2026-12-14T05:30:00Z"}]),"recorded_late");
});
test("Stock status is independent of recorded work; stale data requires review",()=>{
 const now=new Date("2026-12-14T07:00:00Z");
 const o={priority:"immediate",oldest_at:"2026-12-14T06:30:00Z",unknown_lanes:0,unmapped_lanes:0};
 assert.equal(stockReview(o,now),"immediate");
 assert.equal(stockReview({...o,oldest_at:"2026-12-14T04:30:00Z"},now),"verify");
 assert.equal(stockReview({...o,priority:"healthy",unknown_lanes:1},now),"verify");
 assert.equal(stockReview(undefined,now),"verify");
});
test("Weekly planned visits match the six-machine agreement",()=>{
 assert.deepEqual(serviceTargets.map(t=>t.days.length),[5,6,6,3,3,2]);
});

test("service alerts escalate independently without treating a skipped route as completed",()=>{
 assert.deepEqual(serviceAlertKinds("due_soon","healthy",false),["service_due_soon","service_coverage_gap"]);
 assert.deepEqual(serviceAlertKinds("recorded_on_time","immediate",true),["service_stock_immediate"]);
 assert.deepEqual(serviceAlertKinds("not_scheduled","urgent",false),["service_stock_urgent","service_coverage_gap"]);
 assert.deepEqual(serviceAlertKinds("recorded_on_time","verify",false),[]);
});
