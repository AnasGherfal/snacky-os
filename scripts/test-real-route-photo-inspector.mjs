import {isRouteScopeId} from "../src/lib/route-scope-id.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {createHash,createHmac,randomUUID,timingSafeEqual} from "node:crypto";
import {strictSameOrigin} from "../src/lib/request-origin.ts";
import {isTerminalRouteStatus} from "../src/lib/route-workflow.ts";
import {resolveXyProductChangeQuantity} from "../src/lib/xy-product-change-quantity.ts";
import * as connection from "../src/lib/photo-ai-connection.ts";
import * as gallery from "../src/lib/xy-photo-gallery-test.ts";
import * as inspector from "../src/lib/xy-photo-selection-inspector.ts";
import {prepareFinalXyReadback} from "../src/lib/operator-xy-final-review.ts";
const read=p=>fs.readFileSync(p,"utf8");
const routeId="11111111-1111-4111-8111-111111111111",stopId="22222222-2222-4222-8222-222222222222",machineId="33333333-3333-4333-8333-333333333333",waterId="44444444-4444-4444-8444-444444444444",pepsiId="55555555-5555-4555-8555-555555555555";
const proofPath=routeId+"/"+stopId+"-012345678901234567890123.jpg";
const context={params:Promise.resolve({id:routeId,stopId})};
const fakeKey="test-not-a-secret";
const before={slotCode:"021",vmsProductId:"P",productName:"Pepsi",currentQty:16,capacity:20,priceLyd:3};
const other={slotCode:"023",vmsProductId:"W",productName:"Water",currentQty:8,capacity:20,priceLyd:2};
const matches=(row,filters)=>filters.every(([key,value])=>row[key]===value);
const actionNames=["PHOTO_INSPECTION_ACTION","PHOTO_INSPECTION_STARTED","PHOTO_INSPECTION_FAILED","PHOTO_INSPECTION_DEFERRED","PHOTO_CORRECTION_APPROVED","PHOTO_CORRECTION_VERIFIED","PHOTO_CORRECTION_UNVERIFIED","PHOTO_CORRECTION_REJECTED","currentCompletionPhoto","photoAuditState","photoEventId","writePhotoAudit","isSignedPhotoAuditEvent"];
function load(path,imports,exported){
 const source=stripTypeScriptTypes(read(path)).replace(/^import[\s\S]*?;\s*$/gm,"").replace(/\bexport /g,"");
 return new Function(...Object.keys(imports),source+"\nreturn {"+exported.join(",")+"};")(...Object.values(imports));
}
const audit=load("src/lib/route-photo-inspection-audit.ts",{createHash,createHmac,randomUUID,timingSafeEqual,...inspector,process:{env:{SUPABASE_SERVICE_ROLE_KEY:"local-signing-test-key"}}},actionNames);
function harness({active=true,assigned=true,routeMismatch=false,stopStatus="in_progress",routeStatus="in_progress",configured=true,providerStatus=200,providerBody,xyFails=false,savedProof=proofPath,verificationSucceeds=true,pendingQty=false,hidden=false,missingReferences=false}={}){
 const calls=[],machineReads=[],dbReads=[],downloads=[],events=[],writes=[],verifiedCalls=[];
 let live=[{...before},{...other}];
 const profile={id:"operator",team_member_id:"operator",full_name:"Operator",role:"operator",active_status:active?"active":"inactive"};
 const scope={routeId,stopId,machineId,profile};
 const rows={
  routes:[{id:routeId,operator_id:"operator",status:routeStatus}],
  route_stops:[{id:stopId,route_id:routeMismatch?"other":routeId,machine_id:machineId,status:stopStatus}],
  machines:[{id:machineId,name:"Hospital",machine_code:"SNK",vms_machine_id:"vendor-machine"}],
  machine_refill_history:savedProof?[{legacy_refill_id:"route_stop:"+stopId,route_id:routeId,route_stop_id:stopId,machine_id:machineId,machine_photo_path:savedProof}]:[],
  xy_hidden_machine_selections:hidden?[{machine_id:machineId,slot_code:"021"}]:[],
  latest_vms_stock_by_slot:[{machine_id:machineId,slot_code:"021"},{machine_id:machineId,slot_code:"023"}],
  products:[{id:pepsiId,name:"Pepsi",active:true,image_url:"https://local.test/pepsi.jpg"},{id:waterId,name:"Water",active:true,image_url:"https://local.test/water.jpg"}],
  vms_product_mappings:[{product_id:pepsiId,vms_product_id:"P",match_status:"confirmed"},{product_id:waterId,vms_product_id:"W",match_status:"confirmed"}],
  xy_pending_slot_changes:[],xy_stop_quantity_syncs:pendingQty?[{machine_id:machineId,slot_code:"021",status:"pending"}]:[],
  route_stop_items:[],system_activity_logs:events
 };
 function db(table){
  dbReads.push(table);const filters=[];let contains=null,list=null,limit=1000,payload=null,descending=false,executed=false,insertResult;
  const execute=()=>{
   if(payload&&!executed){executed=true;assert.equal(table,"system_activity_logs","only activity evidence may be written");if(payload.id&&events.some(e=>e.id===payload.id)){insertResult={data:null,error:{code:"23505"}};}else{const event={id:randomUUID(),created_at:new Date().toISOString(),...payload};events.push(event);insertResult={data:[event],error:null};}}
   if(payload)return insertResult;
   let data=(rows[table]??[]).filter(r=>matches(r,filters)&&(!contains||Object.entries(contains[1]).every(([k,v])=>r[contains[0]]?.[k]===v))&&(!list||list[1].includes(r[list[0]])));
   if(descending)data=[...data].reverse();return {data:data.slice(0,limit),error:null};
  };
  const q={select(){return q},eq(key,value){if(table==="machines"&&key==="id")machineReads.push(value);filters.push([key,value]);return q},order(key,opts){if(table==="system_activity_logs"&&opts?.ascending===false)descending=true;return q},limit(n){limit=n;return q},contains(key,value){contains=[key,value];return q},in(key,values){list=[key,values];return q},not(){return q},insert(value){payload=value;return q},maybeSingle:async()=>{const r=execute();return {data:r.data?.[0]??null,error:r.error}},single:async()=>{const r=execute();return {data:r.data?.[0]??null,error:r.error}},then(resolve,reject){return Promise.resolve(execute()).then(resolve,reject)}};return q;
 }
 const client={from:db,storage:{from(bucket){assert.equal(bucket,"refill-photos");return {download:async(path)=>{downloads.push(path);return {data:new Blob([new Uint8Array([1,2,3])],{type:"image/jpeg"}),error:null}}}}}};
 const imports={isRouteScopeId,NextResponse:{json:(payload,init)=>new Response(JSON.stringify(payload),init)},getAuthAccessToken:async()=>"local-test-token",getCurrentProfile:async()=>profile,getSupabaseServerClient:()=>client,getSupabaseAdminClient:()=>client,buildOperatorRouteAccessContext:async()=>({}),canAccessOperatorRoute:()=>assigned,strictSameOrigin,isTerminalRouteStatus,readXyMachineLayout:async id=>{machineReads.push(id);if(xyFails)throw Error("unavailable");return live.map(row=>({...row}));},prepareFinalXyReadback,buildPhotoReferenceSheets:async(catalog,ids)=>{
  assert.equal(catalog.length,2);assert.ok(ids.includes("P")&&ids.includes("W"));
  const uniqueIds=new Set(missingReferences?[]:[pepsiId,waterId]);
  return {uniqueIds,labels:new Map([[pepsiId,"R001"],[waterId,"R002"]]),urls:new Map(catalog.map(p=>[p.id,p.imageUrl])),sheets:missingReferences?[]:["data:image/jpeg;base64,fixture"],coverage:{catalogProducts:2,imagesAvailable:2,imagesIncluded:uniqueIds.size,uniqueImages:uniqueIds.size,missingOrAmbiguous:2-uniqueIds.size,limitReached:false}};
 },...connection,...gallery,...inspector,...audit,REFILL_PHOTO_BUCKET:"refill-photos",process:{env:configured?{AI_GATEWAY_API_KEY:fakeKey}:{}},console:{warn(){}},fetch:async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify(providerBody??{output_text:JSON.stringify({photoQuality:"good",observations:[{slotCode:"021",productId:waterId,confidence:"high",visualEvidence:"R002 visible water label"},{slotCode:"023",productId:waterId,confidence:"high",visualEvidence:"R002 visible water label"}]})}),{status:providerStatus});}};
 const api=load("src/app/api/operator/routes/[id]/stops/[stopId]/photo-inspector/route.ts",imports,["GET","POST"]);
 const writer=load("src/app/api/operator/routes/[id]/stops/[stopId]/xy-slot-product/route.ts",{...imports,resolveXyProductChangeQuantity,setXySlotProduct:async args=>{assert.ok(events.some(e=>e.action===audit.PHOTO_CORRECTION_APPROVED&&audit.isSignedPhotoAuditEvent(e)));writes.push(args);return {accepted:true,httpStatus:200,code:"1",message:null}},verifyXySlot:async args=>{verifiedCalls.push(args);const slot={...before,vmsProductId:args.expectedVmsProductId,currentQty:args.expectedStockQty,priceLyd:args.expectedPriceLyd};return {verified:verificationSucceeds,state:verificationSucceeds?slot:before}}},["POST"]);
 return {...api,correct:writer.POST,calls,machineReads,dbReads,downloads,events,writes,verifiedCalls,client,scope,setLive:next=>{live=next}};
}
function request(body={proofPath},origin="https://snacky.example"){
 return new Request("https://snacky.example/api/route/photo-inspector",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
}
const approval=(id,extra={})=>({slotCode:"021",productId:waterId,priceLyd:2,queueOnOffline:false,photoInspectionId:id,photoConfirmedQty:16,photoLaneChecked:true,physicalChangeConfirmed:true,laneDisabledConfirmed:true,...extra});
test("retained inspection diagnostics are scoped to saved proof; no automatic operator completion inspection",()=>{
 const api=read("src/app/api/operator/routes/[id]/stops/[stopId]/photo-inspector/route.ts"),page=read("src/app/operator/routes/[id]/stops/[stopId]/page.tsx"),ui=read("src/components/operator/RoutePhotoInspector.tsx");
 assert.match(api,/currentCompletionPhoto/);assert.match(api,/download\(proofPath\)/);assert.match(api,/scope.machineId/);
 assert.doesNotMatch(api,/formData\(|setXySlotProduct\(|\.insert\(|\.update\(|\.upsert\(/);
 assert.doesNotMatch(page,/RoutePhotoInspector|photoReviewState|setInspectorRevision/);assert.match(page,/const canSubmitStop = stopReadiness\.canComplete && Boolean\(banknoteTopup\) && !stopData\.banknoteTopupUnavailable;/);assert.match(page,/operatorSelfReviewRequired: true/);assert.match(page,/operatorSelfReviewReady: selfReviewReady/);
 assert.match(ui,/void requestAnalysis\(false,true\)/);assert.match(ui,/photoInspectionId:inspection.inspectionId/);assert.doesNotMatch(ui,/type="file"|setXySlotProduct/);
});
test("diagnostics never spend credits and reject unauthorised, closed and cross-origin visits",async()=>{
 const h=harness();const r=await h.GET(new Request("https://snacky.example"),context);const b=await r.json();assert.equal(r.status,200);assert.equal(b.configured,true);assert.equal(b.proofPath,proofPath);assert.equal(h.calls.length,0);assert.equal(JSON.stringify(b).includes(fakeKey),false);
 for(const options of [{active:false},{assigned:false},{routeMismatch:true},{stopStatus:"completed"},{routeStatus:"cancelled"}]){const bad=harness(options);assert.equal((await bad.POST(request(),context)).status,403);assert.equal(bad.calls.length,0);}
 assert.equal((await h.POST(request({proofPath},"https://evil.example"),context)).status,403);
});
test("persisted scan detects water vs Pepsi, survives reload and costs only one request per proof",async()=>{
 const h=harness();const r=await h.POST(request(),context);const b=await r.json();assert.equal(r.status,200,JSON.stringify(b));assert.equal(b.results[0].status,"possible_mismatch");assert.equal(b.results[0].xyQuantity,16);assert.equal(b.results[0].suggestedPriceLyd,2);assert.equal(b.connectionVerified,true);assert.equal(b.results[0].referenceChecked,true);assert.equal(b.referenceCoverage.imagesIncluded,2);
 assert.equal(JSON.parse(h.calls[0].options.body).input[0].content.filter(x=>x.type==="input_image").length,2);
 assert.deepEqual(h.downloads,[proofPath]);assert.equal(h.calls.length,1);assert.equal(h.events.length,2);assert.ok(h.events.every(e=>audit.isSignedPhotoAuditEvent(e)));assert.equal(JSON.parse(h.calls[0].options.body).store,false);
 const reload=await h.GET(new Request("https://snacky.example"),context);assert.equal((await reload.json()).audit.inspection.inspectionId,b.inspectionId);
 assert.equal((await h.POST(request(),context)).status,200);assert.equal(h.calls.length,1);assert.equal(h.writes.length,0);
});
test("stale proof, missing credentials and malformed provider output fail closed; a manual retry is capped",async()=>{
 for(const options of [{savedProof:null},{configured:false},{xyFails:true},{missingReferences:true},{providerStatus:402},{providerStatus:429},{providerBody:{output_text:"invalid"}}]){
  const h=harness(options);const r=await h.POST(request(),context);assert.ok(r.status>=400);assert.equal((await r.json()).ok,false);assert.equal(h.writes.length,0);
 }
 const stale=harness();assert.equal((await stale.POST(request({proofPath:routeId+"/wrong.jpg"}),context)).status,409);assert.equal(stale.calls.length,0);
 const retry=harness({providerStatus:429});await retry.POST(request(),context);await retry.POST(request(),context);assert.equal(retry.calls.length,1);await retry.POST(request({proofPath,retry:true}),context);await retry.POST(request({proofPath,retry:true}),context);assert.equal(retry.calls.length,2);
});
test("server authentication rejects forged or altered photo evidence",async()=>{
 const h=harness();const b=await (await h.POST(request(),context)).json();
 const scan=h.events.find(e=>e.id===b.inspectionId);assert.ok(audit.isSignedPhotoAuditEvent(scan));
 assert.equal(audit.isSignedPhotoAuditEvent({...scan,after_data:{...scan.after_data,results:[]}}),false);
 assert.equal(audit.isSignedPhotoAuditEvent({...scan,metadata:{...scan.metadata,proof_path:"forged"}}),false);
 h.events.push({...scan,id:randomUUID(),metadata:{...scan.metadata,signature:"0".repeat(64)}});
 const result=await audit.photoAuditState(h.client,h.scope,proofPath);
 assert.equal(result.inspection.inspectionId,b.inspectionId);
});
test("operator-approved correction writes one exact product preserving physical count and confirms XY readback",async()=>{
 const h=harness();const b=await (await h.POST(request(),context)).json();
 const res=await h.correct(request(approval(b.inspectionId)),context);const data=await res.json();
 assert.equal(res.status,200,JSON.stringify(data));assert.equal(data.verified,true);
 assert.deepEqual(h.writes,[{vmsMachineId:"vendor-machine",slotCode:"021",vmsProductId:"W",priceLyd:2,stockQty:16}]);
 assert.equal(h.verifiedCalls.length,1);
 assert.equal((await audit.photoAuditState(h.client,h.scope,proofPath)).corrections["021"],"verified");
 assert.equal((await h.correct(request(approval(b.inspectionId)),context)).status,409);
 assert.equal(h.writes.length,1);
});
test("no correction when count, price, product, mapping, proof, approval or pending operation is unsafe",async()=>{
 for(const change of [{photoConfirmedQty:15},{photoLaneChecked:false},{laneDisabledConfirmed:false},{priceLyd:undefined},{productId:pepsiId},{actualSlotQty:17}]){
  const h=harness();const b=await (await h.POST(request(),context)).json();const r=await h.correct(request(approval(b.inspectionId,change)),context);assert.ok(r.status>=400);assert.equal(h.writes.length,0);
 }
 for(const changed of [{currentQty:15},{priceLyd:4},{vmsProductId:"W"},{capacity:19}]){
  const h=harness();const b=await (await h.POST(request(),context)).json();h.setLive([{...before,...changed},other]);assert.ok((await h.correct(request(approval(b.inspectionId)),context)).status>=400);assert.equal(h.writes.length,0);
 }
 const pending=harness({pendingQty:true});const b=await (await pending.POST(request(),context)).json();assert.ok((await pending.correct(request(approval(b.inspectionId)),context)).status>=400);assert.equal(pending.writes.length,0);
 const forged=harness();assert.equal((await forged.correct(request(approval(randomUUID())),context)).status,409);assert.equal(forged.writes.length,0);
});
test("vendor acknowledgement without readback remains unverified and cannot trigger duplicate write or retry queue",async()=>{
 const h=harness({verificationSucceeds:false});const b=await (await h.POST(request(),context)).json();
 const r=await h.correct(request(approval(b.inspectionId)),context);assert.equal(r.status,409);assert.equal((await r.json()).verified,false);assert.equal((await audit.photoAuditState(h.client,h.scope,proofPath)).corrections["021"],"unverified");
 assert.equal((await h.correct(request(approval(b.inspectionId)),context)).status,409);assert.equal(h.writes.length,1);
});
test("remaining issues require documented review; deferral prevents subsequent stale approvals",async()=>{
 const h=harness();const b=await (await h.POST(request(),context)).json();
 assert.equal((await h.POST(request({action:"defer",proofPath,inspectionId:b.inspectionId,reason:"short"}),context)).status,400);
 assert.equal((await h.POST(request({action:"defer",proofPath,inspectionId:b.inspectionId,reason:"Checked manually; management to review"}),context)).status,200);
 assert.equal((await audit.photoAuditState(h.client,h.scope,proofPath)).deferred,true);
 assert.equal((await h.correct(request(approval(b.inspectionId)),context)).status,409);assert.equal(h.writes.length,0);
});

test("photo results prioritize corrective actions without removing manual-review gates",()=>{
 const ui=read("src/components/operator/RoutePhotoInspector.tsx");
 assert.match(ui,/const unresolved=inspection\?\.results\.filter/);
 assert.match(ui,/const blocking=working\|\|Boolean\(proofReady&&inspection&&unresolved.length>0&&!audit\?\.deferred\)/);
 assert.match(ui,/actionable\.map\(renderSelection\)/);assert.match(ui,/manualReview\.map\(renderSelection\)/);assert.match(ui,/reviewed\.map\(renderSelection\)/);
 assert.ok(ui.indexOf("actionable.map(renderSelection)")<ui.indexOf("Save remaining issues for management"));
});
