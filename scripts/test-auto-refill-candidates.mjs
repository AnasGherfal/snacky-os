import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const src=fs.readFileSync(new URL("../src/lib/auto-refill-candidates.ts",import.meta.url),"utf8");
const {selectAutoRefillMachines,sellingExposure}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(src)).toString("base64"));
const now=Date.parse("2026-12-28T18:05:00Z");
const row=(id, overrides={})=>({machineId:id,name:id,status:"active",online:"1",openDays:[1,2,3,4,5,6,7],urgency:"fill_now",actionDate:"2026-12-28",snapshotAt:"2026-12-28T18:00:00Z",stockPercent:50,lastCompletedAt:"2026-12-27T10:00:00Z",blocked:false,...overrides});
test("fallback ranks urgency and oldest visit, respects configured limit, excludes unsafe candidates",()=>{
 const result=selectAutoRefillMachines([row("closed",{openDays:[1]}),row("offline",{online:"0"}),row("stale",{snapshotAt:"2026-12-27T18:00:00Z"}),row("assigned",{blocked:true}),row("old",{lastCompletedAt:"2026-12-23T08:00:00Z"}),row("recent"),row("hospital",{lastCompletedAt:"2026-12-26T08:00:00Z"}),row("later",{urgency:"fill_today"})],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["old","hospital","offline","recent","later"]);
 assert.equal(result.excluded.length,3);
});
test("missing timestamps and unknown schedules are fail closed",()=>{
 const result=selectAutoRefillMachines([row("unknown",{openDays:null}),row("invalid",{snapshotAt:null}),row("future",{actionDate:"2026-12-30"})],"2026-12-29",now);
 assert.deepEqual(result.machineIds,[]);
});

test("recently refilled high-demand university outranks older low-demand machine",()=>{
 const high={dailyUnits:180,dailyGrossProfit:200,grossProfitAtRisk:95};
 const low={dailyUnits:30,dailyGrossProfit:40,grossProfitAtRisk:5};
 const result=selectAutoRefillMachines([row("university",{urgency:"fill_today",stockPercent:64,lastCompletedAt:"2026-12-28T05:00:00Z",commercial:high}),row("mall",{lastCompletedAt:"2026-12-23T05:00:00Z",stockPercent:45,commercial:low}),row("offline",{online:"0",commercial:high})],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["offline","university","mall"]);
 assert.equal(result.commercialAvailable,true);
});
test("commercial priority does not bypass opening days or duplicate route protection",()=>{
 const high={dailyUnits:180,dailyGrossProfit:200,grossProfitAtRisk:95};
 const result=selectAutoRefillMachines([row("closed",{openDays:[1],commercial:high}),row("assigned",{blocked:true,commercial:high}),row("valid")],"2026-12-29",now,6);
 assert.deepEqual(result.machineIds,["valid"]);
});
const commercialSrc=fs.readFileSync(new URL("../src/lib/auto-refill-commercial.ts",import.meta.url),"utf8").split("export async function loadCommercialSignals")[0].replace(/^import .*;$/m,"");
const {buildCommercialSignals,buildVisitSignals,flavorAdjustedLoss,consumerFlavorFamily,estimatePickupBenefit}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(commercialSrc)).toString("base64"));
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

test("demand-driven selection has no fixed stop count and can select zero",()=>{
 const safe=Array.from({length:9},(_,i)=>row("safe"+i,{visitNeed:{expectedShortfallUnits:0,hasDemandEvidence:true,criticalStock:false}}));
 assert.equal(selectAutoRefillMachines(safe,"2026-12-29",now,null).machineIds.length,0);
 const urgent=safe.map(x=>({...x,visitNeed:{expectedShortfallUnits:4,hasDemandEvidence:true,criticalStock:false}}));
 assert.equal(selectAutoRefillMachines(urgent,"2026-12-29",now,null).machineIds.length,9);
 assert.equal(selectAutoRefillMachines([...safe,urgent[0],urgent[1]],"2026-12-29",now,null).machineIds.length,2);
});
test("individual SKU shortage triggers service even when machine is mostly full",()=>{
 const signal=buildVisitSignals([{machineId:"m",productId:"fast",month:"2026-12-01",days:20,units:200,profit:300}],[
 {machineId:"m",productId:"fast",units:2,capacity:7,capturedAt:"2026-12-28T18:00:00Z"},
 {machineId:"m",productId:"slow",units:90,capacity:100,capturedAt:"2026-12-28T18:00:00Z"}],"2026-12-01",new Map([["m",1.25]])).get("m");
 assert.ok(signal.stockPercent>80);
 assert.equal(signal.expectedShortfallUnits,10.5);assert.equal(signal.grossProfitAtRisk,15.75);
 assert.equal(signal.shortfallByProduct.fast,10.5);
});
test("known weekly closures change selling exposure without assuming school sells when closed",()=>{
 const gym={openDays:[1,2,3,4,6,7],siteType:"mall",openingNotes:"@time-restricted 5 16:00"};
 const school={openDays:[1,2,3,4,7],siteType:"school",openingNotes:"@weekly-confirmed"};
 const date=new Date("2026-12-31T05:00:00Z");
 assert.equal(sellingExposure(gym,"2026-12-31",date),2.25);
 assert.equal(sellingExposure(school,"2026-12-31",date),1.75);
});
test("unknown demand and high stock are not automatic visits; critical stock still qualifies",()=>{
 const unknown=row("unknown",{urgency:"fill_today",visitNeed:{expectedShortfallUnits:0,hasDemandEvidence:false,criticalStock:false}});
 const critical=row("critical",{urgency:"fill_now",visitNeed:{expectedShortfallUnits:0,hasDemandEvidence:false,criticalStock:true}});
 assert.deepEqual(selectAutoRefillMachines([unknown,critical],"2026-12-29",now,null).machineIds,["critical"]);
});

test("HT Mall and Attahadi are eligible overnight with fresh verified stock even if offline",()=>{
 const ht=row("HT Mall",{online:"0",stockPercent:40.6,commercial:{dailyUnits:60,dailyGrossProfit:60,grossProfitAtRisk:24}});
 const att=row("Attahadi",{online:"0",stockPercent:72.5,siteType:"university",openDays:[1,2,3,4,6,7],openingNotes:"@weekly-confirmed",commercial:{dailyUnits:90,dailyGrossProfit:100,grossProfitAtRisk:8}});
 const result=selectAutoRefillMachines([ht,att],"2026-12-30",now,null);
 assert.equal(result.machineIds.length,2);
 assert.ok(result.machineIds.includes("HT Mall"));
 assert.ok(result.machineIds.includes("Attahadi"));
 assert.ok(result.ranking.every(r=>r.connectivity==="offline"));
});
test("offline or unknown connectivity does not override stock verification, opening hours, inactivity or duplicate protection",()=>{
 const result=selectAutoRefillMachines([
 row("offline_fresh",{online:"0"}),row("unknown_fresh",{online:null}),
 row("offline_stale",{online:"0",snapshotAt:"2026-12-27T18:00:00Z"}),
 row("offline_closed",{online:"0",openDays:[1]}),
 row("offline_assigned",{online:"0",blocked:true}),
 row("offline_inactive",{online:"0",status:"inactive"})
 ],"2026-12-29",now,null);
 assert.deepEqual(result.machineIds,["offline_fresh","unknown_fresh"]);
 assert.equal(result.excluded.length,4);
});
test("online and offline status do not change commercial priority for equivalent inventory",()=>{
 const a=row("machine",{online:"1",commercial:{dailyUnits:180,dailyGrossProfit:200,grossProfitAtRisk:95}});
 const b=row("other",{commercial:{dailyUnits:30,dailyGrossProfit:40,grossProfitAtRisk:5}});
 const online=selectAutoRefillMachines([a,b],"2026-12-29",now,null);
 const offline=selectAutoRefillMachines([{...a,online:"0"},b],"2026-12-29",now,null);
 assert.deepEqual(offline.machineIds,online.machineIds);
 assert.equal(offline.ranking[0].score,online.ranking[0].score);
});

test("small forecast shortages do not trigger unnecessary visits",()=>{
 const low=row("gym",{stockPercent:79.7,commercial:{dailyUnits:28.8,dailyGrossProfit:25.99,grossProfitAtRisk:1.43},visitNeed:{expectedShortfallUnits:1.4,hasDemandEvidence:true,criticalStock:false}});
 const high=row("khalij",{online:"0",stockPercent:61.9,commercial:{dailyUnits:158.2,dailyGrossProfit:162.89,grossProfitAtRisk:51.87},visitNeed:{expectedShortfallUnits:50.3,hasDemandEvidence:true,criticalStock:false}});
 const result=selectAutoRefillMachines([low,high],"2026-12-29",now,null);
 assert.deepEqual(result.machineIds,["khalij"]);
 assert.match(result.excluded[0].reason,/small relative to normal daily sales/);
});
test("critical stock bypasses low-risk deferral and high-volume low-margin water remains important",()=>{
 const commercial={dailyUnits:100,dailyGrossProfit:50,grossProfitAtRisk:0.5};
 const critical=row("critical",{commercial,visitNeed:{expectedShortfallUnits:1,hasDemandEvidence:true,criticalStock:true}});
 const water=row("water",{commercial,visitNeed:{expectedShortfallUnits:20,hasDemandEvidence:true,criticalStock:false}});
 const result=selectAutoRefillMachines([critical,water],"2026-12-29",now,null);
 assert.equal(result.machineIds.length,2);
});
test("all material visits remain eligible without a daily cap and inactive machines remain excluded",()=>{
 const material=Array.from({length:12},(_,i)=>row("machine"+i,{commercial:{dailyUnits:30,dailyGrossProfit:50,grossProfitAtRisk:10},visitNeed:{expectedShortfallUnits:5,hasDemandEvidence:true,criticalStock:false}}));
 const result=selectAutoRefillMachines([...material,row("HTLand",{status:"inactive",online:"0",visitNeed:{expectedShortfallUnits:300,hasDemandEvidence:true,criticalStock:true}})],"2026-12-29",now,null);
 assert.equal(result.machineIds.length,12);
 assert.match(result.excluded[0].reason,/Inactive/);
});

test("School Doritos risk falls when comparable flavors have stock beyond their own demand",()=>{
 const d=consumerFlavorFamily("Doritos green hot");
 const skus=[{pid:"green",family:d,demand:16.28,stock:6,margin:2.37},{pid:"cool",family:consumerFlavorFamily("Doritos cool ranc"),demand:30.09,stock:45,margin:2.33},{pid:"red",family:consumerFlavorFamily("Doritos red hot"),demand:7.93,stock:13,margin:2.53},{pid:"nacho",family:consumerFlavorFamily("Doritos nacho"),demand:4.08,stock:8,margin:2.31}];
 const raw=flavorAdjustedLoss(skus,0),adjusted=flavorAdjustedLoss(skus);
 assert.ok(Math.abs(raw.profit-24.3636)<.01);
 assert.ok(Math.abs(adjusted.units-5.14)<.001);
 assert.ok(adjusted.profit<raw.profit*.52);
});
test("spare stock is not double counted or taken from another flavor's own demand",()=>{
 const family="doritos";
 const skus=[{pid:"a",family,demand:10,stock:0,margin:2},{pid:"b",family,demand:10,stock:0,margin:2},{pid:"c",family,demand:5,stock:8,margin:2}];
 const loss=flavorAdjustedLoss(skus);
 assert.equal(loss.units,17);assert.equal(loss.profit,34);
});
test("water, unrelated snacks, and missing alternate demand evidence do not erase shortages",()=>{
 assert.equal(consumerFlavorFamily("Water"),null);
 assert.equal(consumerFlavorFamily("Pepsi"),null);
 assert.notEqual(consumerFlavorFamily("Doritos green hot"),consumerFlavorFamily("Spuds Cheese twist 25g"));
 const loss=flavorAdjustedLoss([{pid:"water",family:null,demand:10,stock:0,margin:0.5},{pid:"pepsi",family:null,demand:2,stock:25,margin:1.5}]);
 assert.equal(loss.units,10);assert.equal(loss.profit,5);
});
test("unavailable flavor demand only transfers to verified comparable surplus",()=>{
 const family=consumerFlavorFamily("Doritos green hot");
 const demand=[{machineId:"m",productId:"green",month:"2026-12-01",days:20,units:200,profit:400},{machineId:"m",productId:"cool",month:"2026-12-01",days:20,units:100,profit:200}];
 const stock=[{machineId:"m",productId:"green",units:0,capacity:14,capturedAt:"2026-12-28T18:00:00Z",consumerFamily:family},{machineId:"m",productId:"cool",units:20,capacity:21,capturedAt:"2026-12-28T18:00:00Z",consumerFamily:family}];
 const s=buildVisitSignals(demand,stock,"2026-12-01",new Map([["m",1]])).get("m");
 assert.equal(s.rawSkuShortfallUnits,10);assert.equal(s.rawSkuProfitAtRisk,20);
 assert.equal(s.expectedShortfallUnits,5);assert.equal(s.grossProfitAtRisk,10);assert.equal(s.substitutionRecoveryUnits,5);
});

test("actual available pickup must prevent forecast loss, not just fill other stock",()=>{
 const skus=[{pid:"fast",family:null,demand:20,stock:2,margin:2},{pid:"slow",family:null,demand:1,stock:10,margin:1}];
 assert.deepEqual(estimatePickupBenefit(skus,[{productId:"slow",quantity:8}]),{recoveredUnits:0,protectedProfit:0,remainingRisk:36});
 assert.deepEqual(estimatePickupBenefit(skus,[{productId:"fast",quantity:5}]),{recoveredUnits:5,protectedProfit:10,remainingRisk:26});
});
test("unknown new product does not invent profit; returned old stock is deducted",()=>{
 const skus=[{pid:"fast",family:null,demand:20,stock:10,margin:2}];
 const b=estimatePickupBenefit(skus,[{productId:"new",quantity:20,slotAllocations:[{substituted:true,from_product_id:"fast",return_current_qty:4}]}]);
 assert.deepEqual(b,{recoveredUnits:0,protectedProfit:0,remainingRisk:28});
});
test("missing stock is a verification problem even if queue says not due",()=>{
 const result=selectAutoRefillMachines([row("unknown",{urgency:"monitor",snapshotAt:null})],"2026-12-29",now,null);
 assert.match(result.excluded[0].reason,/snapshot missing/);
});
