import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {buildMorningPickupRecommendations,morningPickupAllowed,matchingMorningRecommendations,pickupPlanSignature,restorePickupDraft,manualPickupDraftNeedsReview,actualLaneEntryLimit} from "../src/lib/morning-pickup-refresh.ts";

const line=(overrides={})=>({id:"l1",stopId:"s1",machineId:"m1",productId:"p1",plannedQty:13,planAt:"2026-11-29T20:00:00Z",allocations:[{slot_code:"011",current_qty:3,capacity:16,final_take_qty:13}],stopOrder:1,...overrides});
const slot=(overrides={})=>({slotCode:"11",productId:"p1",vmsProductId:"v1",currentQty:1,capacity:16,...overrides});
const machine=(overrides={})=>({slots:[slot()],expectedCodes:["011"],readAt:"2026-11-30T06:00:00Z",...overrides});
const recommend=(l=line(),m=machine(),qty=100)=>buildMorningPickupRecommendations([l],new Map([["m1",m]]),new Map([[l.productId,qty]]))[0];

test("overnight sales increase pickup without changing nightly assignment",()=>{
 const original=line();
 const row=recommend(original);
 assert.equal(row.reason,"live_target");
 assert.equal(row.plannedQty,13);
 assert.equal(row.desiredQty,15);
 assert.equal(row.pickupQty,15);
 assert.equal(original.plannedQty,13);
});
test("recent replenishment reduces pickup; partial targets do not expand to capacity",()=>{
 assert.equal(recommend(line(),machine({slots:[slot({currentQty:9})]})).pickupQty,7);
 assert.equal(recommend(line({plannedQty:5,allocations:[{slot_code:"11",current_qty:3,capacity:16,final_take_qty:5}]})).pickupQty,7);
 assert.equal(recommend(line(),machine({slots:[slot({currentQty:16})]})).pickupQty,0);
});
test("empty unconfigured rows do not prevent valid reads; duplicate or missing configured rows fail closed",()=>{
 const empty={slotCode:"12",productId:null,vmsProductId:null,currentQty:0,capacity:0};
 assert.equal(recommend(line(),machine({slots:[slot(),empty]})).pickupQty,15);
 assert.equal(recommend(line(),machine({slots:[slot(),empty],expectedCodes:["11","12"]})).reason,"layout_changed");
 assert.equal(recommend(line(),machine({slots:[slot(),slot({slotCode:"011"})]})).reason,"layout_changed");
});
test("offline, changed products, unknown quantities and pending XY operations keep night plan",()=>{
 for(const m of [machine({blocked:true}),machine({slots:[slot({productId:"different"})]}),machine({slots:[slot({currentQty:null})]}),machine({slots:[slot({vmsProductId:null})]})]){
  const row=recommend(line(),m);
  assert.equal(row.pickupQty,13);
  assert.notEqual(row.reason,"live_target");
 }
});
test("planned product replacements do not become ordinary overnight refills",()=>{
 const row=recommend(line({allocations:[{slot_code:"11",current_qty:3,capacity:16,final_take_qty:13,transition_mode:"replace_now"}]}));
 assert.equal(row.reason,"planned_product_change");
 assert.equal(row.pickupQty,13);
});
test("manual product totals require a recent matching nightly baseline",()=>{
 const l=line({allocations:[]});
 assert.equal(recommend(l).reason,"no_nightly_baseline");
 const baseline={capturedAt:"2026-11-29T19:30:00Z",slots:[slot({currentQty:3})]};
 assert.equal(recommend(l,machine({baseline})).pickupQty,15);
 assert.equal(recommend(l,machine({baseline:{...baseline,capturedAt:"2026-11-29T10:00:00Z"}})).reason,"no_nightly_baseline");
 assert.equal(recommend(l,machine({baseline:{...baseline,slots:[slot({slotCode:"12",currentQty:3})]}})).reason,"layout_changed");
});
test("shared warehouse stock is allocated once, protecting original requirements first",()=>{
 const rows=buildMorningPickupRecommendations([line(),line({id:"l2",stopId:"s2",machineId:"m2",stopOrder:2})],new Map([["m1",machine()],["m2",machine()]]),new Map([["p1",27]]));
 assert.deepEqual(rows.map(r=>r.pickupQty),[14,13]);
 assert.equal(rows.reduce((n,r)=>n+r.pickupQty,0),27);
 assert.equal(rows[1].warehouseLimited,true);
 assert.equal(recommend(line(),machine({blocked:true}),4).pickupQty,4);
});
test("duplicate product assignments at the same machine are not automatically expanded",()=>{
 const rows=buildMorningPickupRecommendations([line(),line({id:"l2"})],new Map([["m1",machine()]]),new Map([["p1",100]]));
 assert.deepEqual(rows.map(r=>r.reason),["duplicate_assignment","duplicate_assignment"]);
});
test("only untouched assigned routes with all stops pending are eligible",()=>{
 const ready={status:"assigned",assigned:true,stopStatuses:["pending","pending"],hasPickup:false,hasPrepared:false,hasChecklist:false};
 assert.equal(morningPickupAllowed(ready),true);
 for(const change of [{status:"completed"},{assigned:false},{stopStatuses:["pending","completed"]},{stopStatuses:[]},{hasPickup:true},{hasPrepared:true},{hasChecklist:true}])assert.equal(morningPickupAllowed({...ready,...change}),false);
});
const identities=[{routeStopItemId:"l1",routeStopId:"s1",machineId:"m1",productId:"p1",requestedQty:13,alreadyPickedQty:0}];
test("stale recommendation cannot attach to changed route line, product, quantity or machine",()=>{
 const row=recommend();
 assert.equal(matchingMorningRecommendations(identities,[row]).get("l1").pickupQty,15);
 for(const change of [{requestedQty:14},{productId:"p2"},{machineId:"m2"},{alreadyPickedQty:1}])assert.equal(matchingMorningRecommendations([{...identities[0],...change}],[row]),null);
 assert.equal(matchingMorningRecommendations(identities,[{...row,pickupQty:101}]),null);
});
test("draft restores exact checked quantities only for unchanged plan and mode",()=>{
 const draft={version:2,signature:pickupPlanSignature(identities,"initial"),touched:true,lines:[{id:"l1",quantity:15,reason:"",notes:""}],checkedIds:["l1"],selectedStopIds:["s1"],extras:[],morningCheckedAt:null};
 assert.equal(restorePickupDraft(draft,identities,"initial").lines[0].quantity,15);
 assert.equal(restorePickupDraft(draft,identities,"remaining"),null);
 assert.equal(restorePickupDraft(draft,[{...identities[0],requestedQty:14}],"initial"),null);
 assert.equal(restorePickupDraft({...draft,lines:[{...draft.lines[0],quantity:-1}]},identities,"initial"),null);
 assert.equal(restorePickupDraft({...draft,checkedIds:["unknown"]},identities,"initial"),null);
 assert.equal(restorePickupDraft(["l1"],identities,"initial"),null);
});
test("extra morning units can be manually recorded in verified matching lanes, bounded by bag and capacity",()=>{
 const input={plannedAddition:13,plannedStart:3,plannedCapacity:16,bagRemaining:15,nightPlanQty:13,pickedForStopQty:15,productId:"p1",slotCode:"011",isProductChange:false,liveSlots:[{slotCode:"11",productId:"p1",capacity:16,currentQty:16,liveStockKnown:true}]};
 assert.equal(actualLaneEntryLimit(input),15);
 assert.equal(actualLaneEntryLimit({...input,bagRemaining:25}),16);
 assert.equal(actualLaneEntryLimit({...input,isProductChange:true}),13);
 assert.equal(actualLaneEntryLimit({...input,pickedForStopQty:13}),13);
 assert.equal(actualLaneEntryLimit({...input,liveSlots:[{...input.liveSlots[0],productId:"p2"}]}),13);
 assert.equal(actualLaneEntryLimit({...input,liveSlots:[{...input.liveSlots[0],liveStockKnown:false}]}),13);
});
test("automatic route refresh is read-only, scoped, and separate from actual pickup confirmation",()=>{
 const api=fs.readFileSync(new URL("../src/app/api/operator/routes/[id]/morning-pickup/route.ts",import.meta.url),"utf8");
 const page=fs.readFileSync(new URL("../src/app/operator/routes/[id]/pick-list/page.tsx",import.meta.url),"utf8");
 assert.match(api,/canAccessOperatorRoute/);
 assert.match(api,/readXyMachineLayout/);
 assert.match(api,/plan_changed_during_refresh/);
 assert.doesNotMatch(api,/\.(?:insert|update|delete|upsert|rpc)\s*\(/);
 assert.match(page,/morning-pickup/);
 assert.match(page,/matchingMorningRecommendations/);
 assert.match(page,/restorePickupDraft/);
 assert.match(page,/confirmPickupDirect/);
 assert.match(page,/allSelectedPickupItemsChecked/);
});

test("Khalij manual Mr Crunch Cheese and Paprika assignments remain fourteen each even with only one seven-unit XY lane",()=>{
 const lines=[
  line({id:"cheese",productId:"cheese",source:"manual_admin_assignment",plannedQty:14,allocations:[]}),
  line({id:"paprika",productId:"paprika",source:"manual_admin_assignment",plannedQty:14,allocations:[]})
 ];
 const slots=[slot({slotCode:"005",productId:"cheese",vmsProductId:"0206",capacity:7,currentQty:0}),slot({slotCode:"003",productId:"paprika",vmsProductId:"0192",capacity:7,currentQty:0})];
 const m=machine({slots,expectedCodes:["003","005"],baseline:{capturedAt:"2026-11-29T19:30:00Z",slots}});
 const warehouse=new Map([["cheese",66],["paprika",51]]);
 const result=buildMorningPickupRecommendations(lines,new Map([["m1",m]]),warehouse);
 assert.deepEqual(result.map(r=>r.pickupQty),[14,14]);
 assert.ok(result.every(r=>r.reason==="manual_assignment"&&r.desiredQty===14&&!r.warehouseLimited));
 assert.equal(recommend(lines[0],m,9).pickupQty,9);
 assert.equal(recommend(lines[0],m,9).warehouseLimited,true);
 assert.equal(recommend(lines[0],machine({blocked:true}),100).pickupQty,14);
 assert.equal(recommend(line({source:"manual_admin_assignment"}),machine(),100).pickupQty,13);
 assert.equal(recommend(line({source:"refill_recommendation"}),machine(),100).pickupQty,15);
});
test("legacy product-total target above existing capacity is retained for layout review",()=>{
 const l=line({plannedQty:14,allocations:[]});
 const slots=[slot({capacity:7,currentQty:0})];
 const m=machine({slots,baseline:{capturedAt:"2026-11-29T19:30:00Z",slots}});
 const result=recommend(l,m);
 assert.equal(result.reason,"planned_product_change");
 assert.equal(result.pickupQty,14);
});
test("stale automatic reductions cannot be attached to manual management quantities; touched draft must be rechecked",()=>{
 const id={...identities[0],source:"manual_admin_assignment",requestedQty:14};
 const stale={...recommend(),plannedQty:14,desiredQty:7,pickupQty:7,reason:"live_baseline"};
 assert.equal(matchingMorningRecommendations([id],[stale]),null);
 const fresh={...stale,reason:"manual_assignment",desiredQty:14,pickupQty:14};
 assert.equal(matchingMorningRecommendations([id],[fresh]).get("l1").pickupQty,14);
 assert.equal(matchingMorningRecommendations([id],[{...fresh,pickupQty:7}]),null);
 assert.equal(matchingMorningRecommendations([id],[{...fresh,pickupQty:7,warehouseQty:7,warehouseLimited:true}]).get("l1").pickupQty,7);
 const saved={id:"l1",quantity:7,reason:"Other",notes:"Morning refresh",morning:stale};
 assert.equal(manualPickupDraftNeedsReview(id,saved),true);
 assert.equal(manualPickupDraftNeedsReview(id,{...saved,quantity:14}),false);
 assert.equal(manualPickupDraftNeedsReview({...id,source:"refill_recommendation"},saved),false);
 assert.equal(manualPickupDraftNeedsReview(id,{...saved,morning:fresh}),false);
});
test("both morning reads carry assignment provenance; pickup screen exposes protected target and clears stale checkmarks",()=>{
 const api=fs.readFileSync(new URL("../src/app/api/operator/routes/[id]/morning-pickup/route.ts",import.meta.url),"utf8");
 const page=fs.readFileSync(new URL("../src/app/operator/routes/[id]/pick-list/page.tsx",import.meta.url),"utf8");
 assert.equal((api.match(/is_checked,slot_allocations,source,created_at,updated_at/g)||[]).length,2);
 assert.match(api,/source:row.source/);
 assert.match(page,/source: optionalText\(item.source\)/);
 assert.match(page,/manualPickupDraftNeedsReview\(item,saved\)/);
 assert.match(page,/restored.checkedIds.filter\(id=>!recheckManualIds.has\(id\)\)/);
 assert.match(page,/Management assignment — not automatically reduced/);
});
