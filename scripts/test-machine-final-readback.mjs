import {isRouteScopeId} from "../src/lib/route-scope-id.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {compareFinalXyReadback,normalizeFinalXySelections,prepareFinalXyReadback,findFilledProductShortfalls,observedFinalStockPeaks} from "../src/lib/operator-xy-final-review.ts";
import {classifyXyLane,normalizeXyLiveSelection} from "../src/lib/xy-vms-data.ts";
import {getStopCompletionReadiness,operatorSelfReviewComplete,OPERATOR_SELF_REVIEW_CHECKS} from "../src/lib/operator-stop-readiness.ts";
const lane=(slotCode, vmsProductId, currentQty, priceLyd=3, capacity=20)=>({slotCode,vmsProductId,currentQty,priceLyd,capacity});
test("machine-edited final 16 is not treated as adding 16 or writing old plan",()=>{
 const readback=[lane("021","water",16)];
 assert.equal(compareFinalXyReadback(readback,readback,["021"]).verified,true);
 assert.equal(compareFinalXyReadback(readback,[lane("021","water",3)]).verified,false);
});
test("changed SKU and placement are allowed if the final physical review matches the fresh machine",()=>{
 const final=[lane("021","chips",16,4),lane("022","water",8,2)];
 assert.equal(compareFinalXyReadback(final,final,["021","022"]).verified,true);
 assert.equal(compareFinalXyReadback(final,[lane("021","water",16,4),lane("022","chips",8,2)]).verified,false);
 assert.equal(compareFinalXyReadback(final,[lane("021","chips",16,5),lane("022","water",8,2)]).verified,false);
});
test("a sale after review, omitted lane, duplicate, stale invalid or overflow stock never verifies",()=>{
 const final=[lane("021","water",16),lane("022","chips",8)];
 assert.equal(compareFinalXyReadback(final,[lane("021","water",15),final[1]]).verified,false);
 assert.equal(compareFinalXyReadback([final[0]],[final[0]],["021","022"]).verified,false);
 assert.equal(compareFinalXyReadback(final,[final[0]]).verified,false);
 assert.equal(normalizeFinalXySelections([final[0],lane("21","water",16)]).problems.length,1);
 for(const invalid of [lane("021","water",null),lane("021","water",21),lane("021",null,1),lane("021","water",3,0)])assert.ok(normalizeFinalXySelections([invalid]).problems.length);
});
test("optional legacy final machine review remains compatible with personal-only stop flow",()=>{
 const base={cleaningDone:true,savedPhoto:true,selectedPhoto:false,photoSaving:false,smartReturnRequired:0,smartReturnOutstanding:0,smartXyRequired:0,smartXyOutstanding:0,compressorInstalled:false,compressorProofReady:false,submitting:false};
 assert.equal(getStopCompletionReadiness(base).canComplete,true);
 assert.equal(getStopCompletionReadiness({...base,finalMachineReviewRequired:true}).canComplete,false);
 assert.equal(getStopCompletionReadiness({...base,finalMachineReviewRequired:true,finalMachineReviewReady:true}).canComplete,true);
});
test("readback endpoint is read-only toward XY, keeps refill accounting intact and requires auth and direct read",()=>{
 const api=fs.readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/quantity-confirmation/route.ts","utf8");
 const page=fs.readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
 assert.match(api,/strictSameOrigin\(request\)/);assert.match(api,/canAccessOperatorRoute/);
 assert.match(api,/compareFinalXyReadback/);assert.doesNotMatch(api,/setXySlotProduct\(/);
 assert.match(api,/finalMachineReadback/);assert.match(api,/confirmation_key: confirmationKey/);
 assert.match(page,/mode: "operator_declaration",\s*manualReview: selfReviewChecks/);
 assert.doesNotMatch(page,/<FinalMachineReview\b|finalMachineReviewRequired:\s*true|finalReviewDecision/);
 assert.match(page,/if \(selections.length\)/);
 assert.match(api,/if\(mode==="machine_readback"\)/);
});

test("a forgotten 3-to-16 update is flagged without guessing the sales history or placement",()=>{
 const filled=[{productId:"water",quantity:13}];
 assert.deepEqual(findFilledProductShortfalls(filled,[{productId:"water",currentQty:3}]),[{productId:"water",filledQty:13,finalQty:3}]);
 assert.deepEqual(findFilledProductShortfalls(filled,[{productId:"water",currentQty:7},{productId:"water",currentQty:9}]),[]);
 assert.deepEqual(findFilledProductShortfalls(filled,[{productId:"chips",currentQty:16}]),[{productId:"water",filledQty:13,finalQty:0}]);
});

// Exercise the actual authorization, readback and evidence persistence route using
// local fake transport and storage. No production machine, credentials or DB used.
import {stripTypeScriptTypes} from "node:module";
import {strictSameOrigin} from "../src/lib/request-origin.ts";
import * as quantity from "../src/lib/machine-quantity-confirmation.ts";
import * as review from "../src/lib/operator-xy-final-review.ts";
import * as verification from "../src/lib/xy-quantity-verification.ts";
const routeId="11111111-1111-4111-8111-111111111111",stopId="22222222-2222-4222-8222-222222222222",machineId="33333333-3333-4333-8333-333333333333",productId="44444444-4444-4444-8444-444444444444",slotId="55555555-5555-4555-8555-555555555555";
const scope={params:Promise.resolve({id:routeId,stopId})};
const current=[lane("021","water",16,3,20)];
const filledItems=[{productId,quantity:13,slotQuantities:[{machineSlotId:slotId,slotCode:"021",quantity:13}]}];
const source=fs.readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/quantity-confirmation/route.ts","utf8");
function harness({live=current,assigned=true,stopStatus="in_progress",mismatch=false,xyFails=false,pending=false,expected=["021"],hidden=[],mapping=true,photoState=null,zeroFillConflicts=[],zeroFillError=null,arrivedAt=null,history=[]}={}){
 const saved=[],reads=[],calls=[],rpcCalls=[];
 const data={
  routes:{id:routeId,operator_id:"operator",status:"in_progress"},
  route_stops:{id:stopId,route_id:mismatch?"wrong-route":routeId,machine_id:machineId,status:stopStatus,arrived_at:arrivedAt,machine:{vms_machine_id:"vendor-machine"}},
  route_stop_items:[{product_id:productId,machine_slot_id:slotId,slot_code:"021",planned_quantity:13,slot_allocations:[{machine_slot_id:slotId,slot_code:"021",current_qty:3,final_take_qty:13}],product:{name:"Water"}}],
  machine_slots:[{id:slotId,product_id:productId,slot_code:"021"}],
  xy_hidden_machine_selections:hidden.map(slot_code=>({slot_code})),
  latest_vms_stock_by_slot:expected.map(slot_code=>({slot_code})),
  xy_stop_quantity_syncs:pending?[{id:"pending"}]:[],
  xy_pending_slot_changes:[],
  vms_stock_snapshots:history,
  vms_product_mappings:mapping?[{vms_product_id:"water",product_id:productId}]:[]
 };
 function from(table){
  reads.push(table);let record;
  const q={select(){return q},eq(){return q},limit(){return q},in(){return q},gte(){return q},lte(){return q},order(){return q},maybeSingle:async()=>({data:data[table]??null,error:null}),then(resolve){return Promise.resolve({data:data[table]??[],error:null}).then(resolve)},upsert(value){assert.equal(table,"route_stop_quantity_confirmations");saved.push(value);record=value;return q},single:async()=>({data:record,error:null})};return q;
 }
 const client={from,async rpc(name,args){assert.equal(name,"snacky_xy_zero_fill_conflicts_v1");assert.equal(args.p_stop_id,stopId);rpcCalls.push(args);return {data:zeroFillConflicts,error:zeroFillError};}};
 const imports={isRouteScopeId,NextResponse:{json:(payload,init)=>new Response(JSON.stringify(payload),init)},revalidatePath:()=>{},getAuthAccessToken:async()=>"local",getCurrentProfile:async()=>({id:"operator",team_member_id:"operator"}),canAccessOperatorRoute:()=>assigned,isOwnerAdminRole:()=>false,buildOperatorRouteAccessContext:async()=>({}),getSupabaseAdminClient:()=>client,getSupabaseServerClient:()=>client,readXyMachineLayout:async id=>{calls.push(id);if(xyFails)throw Error("offline");return live;},strictSameOrigin,currentCompletionPhoto:async()=>photoState?"current-proof":null,photoAuditState:async()=>photoState,...quantity,...review,...verification,operatorSelfReviewComplete};
 const code=stripTypeScriptTypes(source).replace(/^import[\s\S]*?;\s*$/gm,"").replace(/\bexport /g,"");
 return {...new Function(...Object.keys(imports),code+"\nreturn {GET,POST};")(...Object.values(imports)),saved,reads,calls,rpcCalls};
}
function request(payload,origin="https://snacky.example"){return new Request("https://snacky.example/quantity-confirmation",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(payload)});}
const reviewedPayload={mode:"machine_readback",reviewedSelections:current,filledItems};
test("actual endpoint persists verified digital readback separately from planned addition, no XY write",async()=>{
 const h=harness();const r=await h.POST(request(reviewedPayload),scope);const body=await r.json();assert.equal(r.status,200,JSON.stringify(body));assert.equal(h.saved.length,1);assert.equal(h.saved[0].verification_status,"xy_api_verified");assert.equal(h.saved[0].quantity_rows[0].addedQty,13);assert.equal(h.saved[0].quantity_rows[0].finalMachineReadback.selections[0].currentQty,16);assert.deepEqual(h.calls,["vendor-machine"]);
});
test("actual endpoint rejects stale review, omitted lanes, unmapped filled products and pending XY writes",async()=>{
 for(const options of [{live:[lane("021","water",15)]},{expected:["021","022"]},{mapping:false},{pending:true},{xyFails:true}]){
  const h=harness(options);const r=await h.POST(request(reviewedPayload),scope);assert.ok(r.status>=400);assert.equal(h.saved.length,0);
 }
 const h=harness({live:[lane("021","water",3)]});const r=await h.POST(request({...reviewedPayload,reviewedSelections:[lane("021","water",3)]}),scope);assert.equal((await r.json()).code,"XY_FILLED_PRODUCT_SHORTFALL");assert.equal(h.saved.length,0);
});
test("actual endpoint permits documented offline pending evidence without claiming verification or touching XY",async()=>{
 const h=harness({xyFails:true});const r=await h.POST(request({mode:"sync_pending",offlineNote:"Network unavailable at machine",filledItems}),scope);assert.equal(r.status,200);assert.equal(h.saved[0].verification_status,"offline_pending");assert.equal(h.saved[0].offline_reason,"Network unavailable at machine");assert.equal(h.calls.length,1);
});
test("actual endpoint rejects cross-site, foreign, closed and mismatched visits without mutation",async()=>{
 for(const opts of [{assigned:false},{stopStatus:"completed"},{mismatch:true}]){const h=harness(opts);assert.ok((await h.POST(request(reviewedPayload),scope)).status>=400);assert.equal(h.saved.length,0);assert.equal(h.calls.length,0);}
 const h=harness();assert.equal((await h.POST(request(reviewedPayload,"https://evil.example"),scope)).status,403);assert.equal(h.reads.length,0);
});

test("old automatic photo discrepancies no longer block final quantity confirmation",async()=>{const state={inspection:{results:[{slotCode:"021",status:"possible_mismatch"}]},deferred:false,corrections:{}};const h=harness({photoState:state});const r=await h.POST(request(reviewedPayload),scope);assert.equal(r.status,200);assert.equal(h.saved.length,1);assert.doesNotMatch(source,/photoAuditState|PHOTO_REVIEW_REQUIRED/);});


test("Attahadi sparse layout ignores only known XY placeholder channels absent from expected physical layout",()=>{
 const real=["001","003","005","007","009"].map(code=>lane(code,"chips",8,3,12));
 const codes=real.map(row=>row.slotCode);
 const phantom=["002","004","006","008","010"].map(code=>lane(code,"0000",255,null,255));
 const live=[...real,...phantom];
 const normalized=normalizeFinalXySelections(live,codes);
 assert.deepEqual(normalized.rows,real);
 assert.deepEqual(normalized.problems,[]);
 assert.equal(compareFinalXyReadback(real,live,codes).verified,true);
 assert.equal(compareFinalXyReadback(real,live,[...codes,"002"]).verified,false);
 assert.equal(compareFinalXyReadback(real,live,[]).verified,false);
 assert.equal(compareFinalXyReadback(real,[...real,lane("002",null,2,null,12)],codes).verified,false);
 assert.equal(compareFinalXyReadback(real,[...real,lane("002","new-product",3,4,12)],codes).verified,false);
 assert.equal(compareFinalXyReadback(real,[...real.slice(1),...phantom],codes).verified,false);
 assert.equal(compareFinalXyReadback(live,live,codes).verified,false);
 assert.ok(normalizeFinalXySelections(phantom,codes).rows.length===0);
});
test("actual endpoint ignores unconfigured sentinel but rejects malformed expected lanes",async()=>{
 const phantom=lane("022","0000",255,null,255);
 const h=harness({live:[...current,phantom]});
 const r=await h.POST(request(reviewedPayload),scope);
 assert.equal(r.status,200,JSON.stringify(await r.json()));
 assert.equal(h.saved[0].quantity_rows[0].finalMachineReadback.selections.length,1);
 const expected=harness({live:[...current,phantom],expected:["021","022"]});
 assert.equal((await expected.POST(request(reviewedPayload),scope)).status,409);
 assert.equal(expected.saved.length,0);
});

test("HTMall owner-confirmed absent channels do not block final review regardless of unassigned stock values",()=>{
 const real=["001","003","005","007","009","021","024","025","027","028","029","030"].map(code=>lane(code,"water",3,3,16));
 const absent=["002","004","006","008","010"];
 const unassigned=absent.map((code,i)=>lane(code,i%2?"0000":null, i+1,null,16));
 const prepared=prepareFinalXyReadback([...real,...unassigned],real.map(row=>row.slotCode),absent);
 assert.deepEqual(prepared.problems,[]);
 assert.deepEqual(prepared.ignoredCodes,absent);
 assert.deepEqual(prepared.rows,real);
 assert.equal(compareFinalXyReadback(real,prepared.rows,prepared.expectedCodes).verified,true);
 // These same numbers on a different machine must remain real selections.
 assert.equal(prepareFinalXyReadback([...real,...unassigned],real.map(row=>row.slotCode),[]).problems.length,5);
 assert.ok(prepareFinalXyReadback([...real,lane("002","chips",3,3,16)],real.map(row=>row.slotCode),absent).problems.some(p=>p.includes("Previously absent selection now assigned")));
 assert.ok(prepareFinalXyReadback([...real,lane("022",null,3,null,16)],real.map(row=>row.slotCode),absent).problems.length);
 assert.ok(prepareFinalXyReadback(real,[...real.map(row=>row.slotCode),"023"],absent).problems.length);
});
test("server completion respects machine-specific exclusions without suppressing newly assigned product",async()=>{
 const absent=["002","004","006","008","010"];
 const placeholders=absent.map(code=>lane(code,null,2,null,16));
 const good=harness({live:[...current,...placeholders],hidden:absent});
 assert.equal((await good.POST(request(reviewedPayload),scope)).status,200);
 const conflict=harness({live:[...current,lane("002","water",3)],hidden:absent});
 assert.equal((await conflict.POST(request(reviewedPayload),scope)).status,409);
 assert.equal(conflict.saved.length,0);
});
test("final review UI consumes the same server scope as completion instead of stale phone selections",()=>{
 const api=fs.readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/xy-live-layout/route.ts","utf8");
 const ui=fs.readFileSync("src/components/operator/FinalMachineReview.tsx","utf8");
 assert.match(api,/const finalReview = prepareFinalXyReadback\(slots/);
 assert.match(api,/ignoredFinalCodes\.has/);
 assert.match(source,/prepareFinalXyReadback\(layout/);
 assert.match(ui,/payload\.finalReview/);
 assert.doesNotMatch(ui,/normalizeFinalXySelections\(payload\.slots/);
});

test("all HTMall unassigned XY channels are excluded automatically, not one shelf at a time",()=>{
 const configured=["001","003","005","007","009","011","013","015","017","019","021","024","025","027","028","029","030"];
 const real=configured.map(code=>lane(code,"water",3,3,16));
 const rawChannels=["002","004","006","008","010","012","014","016","018","020","022","023","026"].map((hdbh,i)=>({hdbh,spbh:i%2?"0000":"",spmc:"",hdkc:i+1,hdrl:16}));
 const placeholders=rawChannels.map(raw=>({...normalizeXyLiveSelection(raw),vendorUnassigned:classifyXyLane(raw).kind==="placeholder"&&!normalizeXyLiveSelection(raw).productName}));
 const prepared=prepareFinalXyReadback([...real,...placeholders],configured,[]);
 assert.deepEqual(prepared.problems,[]);
 assert.deepEqual(prepared.rows,real);
 assert.deepEqual(prepared.ignoredCodes,rawChannels.map(row=>row.hdbh));
 // Another machine may really have 012: a missing identity remains an error.
 assert.ok(prepareFinalXyReadback([...real,...placeholders],[...configured,"012"],[]).problems.length);
 // A newly configured live lane is included, irrespective of prior numbering.
 const added=lane("012","water",1,3,16);
 assert.ok(prepareFinalXyReadback([...real,added],configured,[]).rows.some(row=>row.slotCode==="012"));
 assert.ok(prepareFinalXyReadback([...real,lane("012",null,1,null,16)],configured,[]).problems.length);
 assert.ok(prepareFinalXyReadback(placeholders,[],[]).problems.length);
});
test("completion ignores raw classified unassigned channels without a manual hide list",async()=>{
 const ph=["012","014","016","018","020"].map(code=>({...lane(code,null,5,null,16),vendorUnassigned:true}));
 const h=harness({live:[...current,...ph]});
 assert.equal((await h.POST(request(reviewedPayload),scope)).status,200);
 const bad=harness({live:[...current,...ph],expected:["021","012"]});
 assert.equal((await bad.POST(request(reviewedPayload),scope)).status,409);
 assert.equal(bad.saved.length,0);
});

test("zero-fill contradiction blocks confirmation before evidence is persisted, including offline review",async()=>{
 const conflict={product_name:"Water",expected_qty:13,reported_added_qty:0,xy_increase:13};
 const zeroItems=[{...filledItems[0],quantity:0,slotQuantities:[{machineSlotId:slotId,slotCode:"021",quantity:0}]}];
 for(const payload of [{...reviewedPayload,filledItems:zeroItems},{mode:"sync_pending",offlineNote:"Network unavailable",filledItems:zeroItems}]){
  const h=harness({zeroFillConflicts:[conflict],xyFails:payload.mode==="sync_pending"});
  const r=await h.POST(request(payload),scope);
  assert.equal(r.status,409,JSON.stringify(await r.json()));
  assert.equal(h.saved.length,0);
  assert.equal(h.rpcCalls.length,1);
 }
});
test("database validation error fails closed rather than saving unverified evidence",async()=>{
 const h=harness({zeroFillError:{message:"validation unavailable"}});
 const r=await h.POST(request(reviewedPayload),scope);
 assert.ok(r.status>=400);
 assert.equal(h.saved.length,0);
 assert.equal(h.rpcCalls.length,1);
});

 test("Elite School known unchanged phantom assignments are excluded, but a changed signature remains a blocking contradiction",()=>{
 const id="448a321b-efb9-4463-9364-c211a5c3e9ad";
 const real=["031","033","035","037","039"].map(code=>lane(code,"0001",0,5,8));
 const ghosts=[lane("002","0096",7,5,7),lane("036","0200",8,3,8),lane("038","0200",8,3,8),lane("040","0185",8,3,8)];
 const hidden=ghosts.map(row=>row.slotCode),configured=[...real,...ghosts].map(row=>row.slotCode);
 const prepared=prepareFinalXyReadback([...real,...ghosts],configured,hidden,id);
 assert.deepEqual(prepared.problems,[]);assert.deepEqual(prepared.rows,real);assert.deepEqual(prepared.ignoredCodes,hidden);
 assert.equal(findFilledProductShortfalls([{productId:"blue",quantity:68}],prepared.rows.map(row=>({productId:"blue",currentQty:row.currentQty})))[0].finalQty,0);
 assert.ok(prepareFinalXyReadback([...real,...ghosts],configured,hidden,"other-machine").problems.length);
 assert.ok(prepareFinalXyReadback([...real,{...ghosts[0],currentQty:6},...ghosts.slice(1)],configured,hidden,id).problems.length);
 });

test("online wrong product cannot be bypassed with pending, offline or screenshot modes",async()=>{
 for(const code of ["037","052","021","001"]){
  const h=harness({live:[lane(code,"wrong-sku",13)],expected:[code]});
  for(const mode of ["sync_pending","machine_offline"]){
   const response=await h.POST(request({mode,offlineNote:"product not matching",filledItems}),scope);
   assert.equal(response.status,409);assert.equal((await response.json()).code,"XY_FILLED_PRODUCT_CORRECTION_REQUIRED");assert.equal(h.saved.length,0);
  }
 }
});
test("online matching stock still requires real review, offline still saves pending",async()=>{
 const h=harness();
 const response=await h.POST(request({mode:"sync_pending",offlineNote:"network unavailable",filledItems}),scope);
 assert.equal(response.status,409);assert.equal((await response.json()).code,"XY_ONLINE_REVIEW_REQUIRED");assert.equal(h.saved.length,0);
 const offline=harness({xyFails:true});
 assert.equal((await offline.POST(request({mode:"sync_pending",offlineNote:"network unavailable",filledItems}),scope)).status,200);
 assert.equal(offline.saved[0].verification_status,"offline_pending");
});

const visitStart="2026-12-08T05:41:00Z",snapshotTime="2026-12-08T05:50:00Z",reviewTime="2026-12-08T06:10:00Z";
const sample=(slot_code,vms_product_id,current_qty,capacity=7,captured_at=snapshotTime)=>({slot_code,vms_product_id,current_qty,capacity,captured_at});
test("Khalij moved Bebeto and Shark stock survive sales after an observed in-visit refill",()=>{
 const filled=[{productId:"peach",quantity:7},{productId:"shark",quantity:3}];
 const live=[{...lane("040","0176",6,4,7),productId:"peach"},{...lane("052","0214",6,5,7),productId:"shark"}];
 const history=[sample("037","0176",0,7,"2026-12-08T05:30:00Z"),sample("040","0176",7),sample("052","0214",7)];
 const peaks=observedFinalStockPeaks(live,history,visitStart,reviewTime);
 assert.deepEqual(peaks,{peach:7,shark:7});
 assert.deepEqual(findFilledProductShortfalls(filled,live,peaks),[]);
 // Missing or zero stock is never excused by historical peaks.
 assert.equal(findFilledProductShortfalls(filled,[{...live[0],currentQty:0},live[1]],peaks).length,1);
 assert.equal(findFilledProductShortfalls(filled,[live[1]],peaks).length,1);
});
test("stock history rejects stale, wrong-slot, wrong-SKU, duplicate, overflow and partial snapshots",()=>{
 const live=[{...lane("040","0176",3,4,7),productId:"peach"},{...lane("039","0176",3,4,7),productId:"peach"}];
 const fill=[{productId:"peach",quantity:12}];
 const valid=[sample("040","0176",7),sample("039","0176",7)];
 const verify=history=>findFilledProductShortfalls(fill,live,observedFinalStockPeaks(live,history,visitStart,reviewTime)).length;
 assert.equal(verify(valid),0);
 for(const invalid of [
  valid.map(r=>({...r,captured_at:"2026-12-08T05:30:00Z"})),
  valid.map(r=>({...r,captured_at:"2026-12-08T06:20:00Z"})),
  [sample("037","0176",7),valid[1]],[sample("040","0204",7),valid[1]],
  [valid[0],valid[0],valid[1]],[sample("040","0176",8),valid[1]],
  [valid[0]],[valid[0],{...valid[1],captured_at:"2026-12-08T05:55:00Z"}],
 ])assert.equal(verify(invalid),1);
});
test("actual endpoint independently accepts in-visit stock evidence, not a client-supplied peak",async()=>{
 const live=[lane("021","water",12,3,20)];
 const payload={...reviewedPayload,reviewedSelections:live,observedPeaks:{[productId]:999}};
 const h=harness({live,arrivedAt:visitStart,history:[sample("021","water",16,20)]});
 const r=await h.POST(request(payload),scope);assert.equal(r.status,200,JSON.stringify(await r.json()));assert.equal(h.saved.length,1);
 const stale=harness({live,arrivedAt:visitStart,history:[sample("021","water",16,20,"2026-12-08T05:30:00Z")]});
 const bad=await stale.POST(request(payload),scope);assert.equal(bad.status,409);assert.equal(stale.saved.length,0);
});

test("explicit management exception allows online unresolved XY discrepancies without claiming verification",async()=>{
 for(const options of [{live:[lane("021","wrong-sku",13)]},{live:[lane("021","water",3)]},{xyFails:true},{pending:true},{}]){
  const h=harness(options);
  const response=await h.POST(request({mode:"review_exception",offlineNote:"XY data cannot be reconciled with physical count",filledItems}),scope);
  assert.equal(response.status,200,JSON.stringify(await response.json()));
  assert.equal(h.saved.length,1);assert.equal(h.saved[0].verification_status,"offline_pending");assert.equal(h.saved[0].auto_sync_eligible,false);
  assert.equal(h.saved[0].offline_reason,"XY data cannot be reconciled with physical count");
  assert.equal(h.saved[0].quantity_rows[0].addedQty,13);assert.equal(h.saved[0].quantity_rows[0].finalMachineReadback,undefined);
 }
});
test("explicit exception requires explanation and preserves independent accounting and access guards",async()=>{
 for(const opts of [{},{assigned:false},{stopStatus:"completed"},{zeroFillConflicts:[{product_name:"Water"}]},{zeroFillError:{message:"unavailable"}}]){
  const h=harness(opts);
  const response=await h.POST(request({mode:"review_exception",offlineNote:Object.keys(opts).length?"XY returned incorrect quantities":"short",filledItems}),scope);
  assert.ok(response.status>=400);assert.equal(h.saved.length,0);
 }
});
test("legacy exception UI remains compatible; normal operator completion does not require it",()=>{
 const ui=fs.readFileSync("src/components/operator/FinalMachineReview.tsx","utf8");
 const page=fs.readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
 assert.match(ui,/!busy&&!repairing\?<details/);
 assert.doesNotMatch(ui,/shortfalls\.length===0&&error\?<details/);
 assert.match(ui,/onDecision\(\{kind:"exception",reason:exception.trim\(\)\}\)/);
 assert.doesNotMatch(page,/<FinalMachineReview\b|mode: "review_exception"/);
 assert.match(page,/mode: "operator_declaration"/);
});


test("operator declaration saves actual refill accounting without reading XY or claiming verification",async()=>{
 for(const options of [{xyFails:true},{pending:true},{live:[lane("021","water",3)]},{}]){
  const h=harness(options);
  const r=await h.POST(request({mode:"operator_declaration",manualReview:[...OPERATOR_SELF_REVIEW_CHECKS],filledItems}),scope);
  assert.equal(r.status,200,JSON.stringify(await r.json()));
  assert.equal(h.calls.length,0);assert.equal(h.saved.length,1);
  const record=h.saved[0];assert.equal(record.verification_status,"offline_pending");assert.equal(record.auto_sync_eligible,false);
  assert.equal(record.offline_reason,quantity.OPERATOR_DECLARATION_REASON);
  assert.equal(record.quantity_rows[0].addedQty,13);assert.equal(record.quantity_rows[0].finalMachineReadback,undefined);
  assert.equal(h.rpcCalls.length,1);assert.equal(h.rpcCalls[0].p_live_readback,null);
 }
});
test("operator declaration rejects missing checks, incorrect custody, closed routes and zero-fill conflicts",async()=>{
 for(const [options,manualReview,items] of [[{},[],filledItems],[{},OPERATOR_SELF_REVIEW_CHECKS.slice(0,-1),filledItems],[{assigned:false},OPERATOR_SELF_REVIEW_CHECKS,filledItems],[{stopStatus:"completed"},OPERATOR_SELF_REVIEW_CHECKS,filledItems],[{zeroFillConflicts:[{product_name:"Water"}]},OPERATOR_SELF_REVIEW_CHECKS,filledItems],[{zeroFillError:{message:"unavailable"}},OPERATOR_SELF_REVIEW_CHECKS,filledItems],[{},OPERATOR_SELF_REVIEW_CHECKS,[{productId,quantity:-1}]]]){
  const h=harness(options);const r=await h.POST(request({mode:"operator_declaration",manualReview,filledItems:items}),scope);
  assert.ok(r.status>=400);assert.equal(h.saved.length,0);assert.equal(h.calls.length,0);
 }
 const h=harness();const r=await h.POST(request({mode:"review_exception",offlineNote:quantity.OPERATOR_DECLARATION_REASON,filledItems}),scope);
 assert.ok(r.status>=400);assert.equal(h.saved.length,0);
});
