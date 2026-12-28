import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const src=fs.readFileSync(new URL("../src/lib/auto-refill-candidates.ts",import.meta.url),"utf8");
const {selectAutoRefillMachines}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(src)).toString("base64"));
const now=Date.parse("2026-12-28T18:05:00Z");
const row=(id, overrides={})=>({machineId:id,name:id,status:"active",online:"1",openDays:[1,2,3,4,5,6,7],urgency:"fill_now",actionDate:"2026-12-28",snapshotAt:"2026-12-28T18:00:00Z",stockPercent:50,lastCompletedAt:"2026-12-27T10:00:00Z",blocked:false,...overrides});
test("pilot ranks urgency and oldest visit, caps at three, excludes unsafe candidates",()=>{
 const result=selectAutoRefillMachines([row("closed",{openDays:[1]}),row("offline",{online:"0"}),row("stale",{snapshotAt:"2026-12-27T18:00:00Z"}),row("assigned",{blocked:true}),row("old",{lastCompletedAt:"2026-12-23T08:00:00Z"}),row("recent"),row("hospital",{lastCompletedAt:"2026-12-26T08:00:00Z"}),row("later",{urgency:"fill_today"})],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["old","hospital","recent"]);
 assert.equal(result.excluded.length,5);
});
test("missing timestamps and unknown schedules are fail closed",()=>{
 const result=selectAutoRefillMachines([row("unknown",{openDays:null}),row("invalid",{snapshotAt:null}),row("future",{actionDate:"2026-12-30"})],"2026-12-29",now);
 assert.deepEqual(result.machineIds,[]);
});
