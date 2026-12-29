import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const src=fs.readFileSync(new URL("../src/lib/auto-refill-candidates.ts",import.meta.url),"utf8");
const {selectAutoRefillMachines}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(src)).toString("base64"));
const now=Date.parse("2026-12-28T18:05:00Z");
const row=(id, overrides={})=>({machineId:id,name:id,status:"active",online:"1",openDays:[1,2,3,4,5,6,7],urgency:"fill_now",actionDate:"2026-12-28",snapshotAt:"2026-12-28T18:00:00Z",stockPercent:50,lastCompletedAt:"2026-12-27T10:00:00Z",blocked:false,...overrides});
test("fallback ranks urgency and oldest visit, respects configured limit, excludes unsafe candidates",()=>{
 const result=selectAutoRefillMachines([row("closed",{openDays:[1]}),row("offline",{online:"0"}),row("stale",{snapshotAt:"2026-12-27T18:00:00Z"}),row("assigned",{blocked:true}),row("old",{lastCompletedAt:"2026-12-23T08:00:00Z"}),row("recent"),row("hospital",{lastCompletedAt:"2026-12-26T08:00:00Z"}),row("later",{urgency:"fill_today"})],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["old","hospital","recent","later"]);
 assert.equal(result.excluded.length,4);
});
test("missing timestamps and unknown schedules are fail closed",()=>{
 const result=selectAutoRefillMachines([row("unknown",{openDays:null}),row("invalid",{snapshotAt:null}),row("future",{actionDate:"2026-12-30"})],"2026-12-29",now);
 assert.deepEqual(result.machineIds,[]);
});

test("recently refilled high-demand university outranks older low-demand machine",()=>{
 const high={dailyUnits:180,dailyGrossProfit:200,grossProfitAtRisk:95};
 const low={dailyUnits:30,dailyGrossProfit:40,grossProfitAtRisk:5};
 const result=selectAutoRefillMachines([row("university",{urgency:"fill_today",stockPercent:64,lastCompletedAt:"2026-12-28T05:00:00Z",commercial:high}),row("mall",{lastCompletedAt:"2026-12-23T05:00:00Z",stockPercent:45,commercial:low}),row("offline",{online:"0",commercial:high})],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["university","mall"]);
 assert.equal(result.commercialAvailable,true);
});
test("commercial priority does not bypass opening days or duplicate route protection",()=>{
 const high={dailyUnits:180,dailyGrossProfit:200,grossProfitAtRisk:95};
 const result=selectAutoRefillMachines([row("closed",{openDays:[1],commercial:high}),row("assigned",{blocked:true,commercial:high}),row("valid")],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["valid"]);
});
const commercialSrc=fs.readFileSync(new URL("../src/lib/auto-refill-commercial.ts",import.meta.url),"utf8").split("export async function loadCommercialSignals")[0].replace(/^import .*;$/m,"");
const {buildCommercialSignals}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(commercialSrc)).toString("base64"));
test("blends monthly demand and estimates shortfall only for known stock",()=>{
 const rows=[{machineId:"a",productId:"p",month:"2026-12-01",days:20,units:200,profit:200},{machineId:"a",productId:"p",month:"2026-11-01",days:30,units:600,profit:600},{machineId:"b",productId:"p",month:"2026-12-01",days:20,units:100,profit:100}];
 const signals=buildCommercialSignals(rows,[{machineId:"a",productId:"p",units:10}],"2026-12-01");
 assert.deepEqual(signals.get("a"),{dailyUnits:14,dailyGrossProfit:14,grossProfitAtRisk:18});
 assert.deepEqual(signals.get("b"),{dailyUnits:5,dailyGrossProfit:5,grossProfitAtRisk:0});
});

test("dated closure overrides weekly schedule and confirmed open",()=>{
 const result=selectAutoRefillMachines([row("closed",{siteType:"university",openingNotes:"@open 2026-12-01 .. 2026-12-31\n@closed 2026-12-29 .. 2027-01-02"}),row("hospital")],"2026-12-29",now);
 assert.deepEqual(result.machineIds,["hospital"]);assert.match(result.excluded[0].reason,/closed/);
});
test("education sites require date confirmation even if online",()=>{
 const result=selectAutoRefillMachines([row("unknown",{siteType:"university"}),row("confirmed",{siteType:"school",openingNotes:"@open 2026-12-29"}),row("other",{siteType:"hospital",openingNotes:"@verify"})],"2026-12-29",now);
 assert.deepEqual(result.machineIds,["confirmed"]);assert.equal(result.ranking[0].openingBasis,"confirmed_open");
});
test("term range respects weekly days and explicit date can override",()=>{
 const result=selectAutoRefillMachines([row("regular",{siteType:"school",openDays:[1],openingNotes:"@open 2026-12-01 .. 2026-12-31"}),row("exception",{siteType:"school",openDays:[1],openingNotes:"@open 2026-12-29"})],"2026-12-29",now);
 assert.deepEqual(result.machineIds,["exception"]);
});
test("invalid calendar record fails closed, expired opening does not confirm",()=>{
 const result=selectAutoRefillMachines([row("invalid",{openingNotes:"@closed 2026-02-30"}),row("expired",{siteType:"school",openingNotes:"@open 2026-12-28"}),row("hospital")],"2026-12-29",now);
 assert.deepEqual(result.machineIds,["hospital"]);
});

test("owner-confirmed school and university weekly schedules permit regular open days",()=>{
 const university=row("university",{siteType:"university",openDays:[1,2,3,4,6,7],openingNotes:"@weekly-confirmed"});
 const school=row("school",{siteType:"school",openDays:[1,2,3,4,7],openingNotes:"@weekly-confirmed"});
 assert.equal(selectAutoRefillMachines([university,school],"2026-12-30",now).machineIds.length,2);
 assert.deepEqual(selectAutoRefillMachines([university,school],"2027-01-01",now).machineIds,[]);
 assert.deepEqual(selectAutoRefillMachines([university,school],"2027-01-02",now).machineIds,["university"]);
});
test("weekly confirmation never overrides special closure or explicit verification requirement",()=>{
 const result=selectAutoRefillMachines([row("holiday",{siteType:"school",openingNotes:"@weekly-confirmed\n@closed 2026-12-29"}),row("verify",{siteType:"university",openingNotes:"@weekly-confirmed\n@verify"})],"2026-12-29",now);
 assert.deepEqual(result.machineIds,[]);
});
test("Friday gym reopening cannot be assumed accessible for an untimed route",()=>{
 const gym=row("gym",{siteType:"mall",openDays:[1,2,3,4,6,7],openingNotes:"@weekly-confirmed\n@time-restricted 5 16:00\n@open 2027-01-01"});
 const friday=selectAutoRefillMachines([gym],"2027-01-01",now);
 assert.deepEqual(friday.machineIds,[]);assert.match(friday.excluded[0].reason,/16:00/);
 assert.deepEqual(selectAutoRefillMachines([gym],"2026-12-31",now).machineIds,["gym"]);
});
