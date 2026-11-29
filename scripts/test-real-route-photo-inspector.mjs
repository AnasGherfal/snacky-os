import test from "node:test";import assert from "node:assert/strict";import fs from "node:fs";
const read=p=>fs.readFileSync(p,"utf8");
test("real photo inspection is scoped to assigned active route stop, not browser-supplied machine",()=>{const api=read("src/app/api/operator/routes/[id]/stops/[stopId]/photo-inspector/route.ts");assert.match(api,/canAccessOperatorRoute/);assert.match(api,/stop.route_id!==routeId/);assert.match(api,/String\(stop.machine_id\)/);assert.match(api,/strictSameOrigin/);assert.match(api,/readXyMachineLayout/);assert.doesNotMatch(api,/form.get\("machineId"\)|setXySlotProduct\(|\.insert\(|\.update\(|\.upsert\(/);});
test("actual refill photo feeds AI without a second file picker or changing completion requirements",()=>{const page=read("src/app/operator/routes/[id]/stops/[stopId]/page.tsx");const ui=read("src/components/operator/RoutePhotoInspector.tsx");assert.match(page,/setInspectorPhoto\(SUPPORTED_PROOF_PHOTO_TYPES/);assert.match(page,/<RoutePhotoInspector/);assert.match(page,/const canSubmitStop = stopReadiness.canComplete/);assert.match(ui,/form.set\("photo",photo\)/);assert.doesNotMatch(ui,/type="file"|setXySlotProduct/);});

import {stripTypeScriptTypes} from "node:module";
import {strictSameOrigin} from "../src/lib/request-origin.ts";
import * as connection from "../src/lib/photo-ai-connection.ts";
import * as gallery from "../src/lib/xy-photo-gallery-test.ts";
import * as inspector from "../src/lib/xy-photo-selection-inspector.ts";
const routeId="11111111-1111-4111-8111-111111111111",stopId="22222222-2222-4222-8222-222222222222",machineId="33333333-3333-4333-8333-333333333333";
const context={params:Promise.resolve({id:routeId,stopId})};
const endpointSource=read("src/app/api/operator/routes/[id]/stops/[stopId]/photo-inspector/route.ts");
const fakeKey="test-not-a-secret";
function harness({active=true,assigned=true,routeMismatch=false,stopStatus="in_progress",routeStatus="in_progress",configured=true,providerStatus=200,providerBody,xyFails=false}={}){
 const calls=[],machineReads=[],dbReads=[];
 const rows={
  routes:{id:routeId,operator_id:"operator",status:routeStatus},
  route_stops:{id:stopId,route_id:routeMismatch?"other":routeId,machine_id:machineId,status:stopStatus},
  machines:{id:machineId,name:"Hospital",machine_code:"SNK",vms_machine_id:"vendor-machine"},
  xy_hidden_machine_selections:[],
  products:[{id:"p",name:"Pepsi"},{id:"w",name:"Water"}],
  vms_product_mappings:[{product_id:"p",vms_product_id:"P"},{product_id:"w",vms_product_id:"W"}]
 };
 function db(table){dbReads.push(table);const q={select(){return q},eq(column,value){if(table==="machines"&&column==="id")machineReads.push(value);return q},order(){return q},limit(){return q},maybeSingle:async()=>({data:rows[table],error:null}),then(resolve){return Promise.resolve({data:rows[table],error:null}).then(resolve)}};return q;}
 const client={from:db};
 const imports={NextResponse:{json:(payload,init)=>new Response(JSON.stringify(payload),init)},getAuthAccessToken:async()=>"local-test-token",getCurrentProfile:async()=>({active_status:active?"active":"inactive",id:"operator"}),getSupabaseServerClient:()=>client,getSupabaseAdminClient:()=>client,buildOperatorRouteAccessContext:async()=>({}),canAccessOperatorRoute:()=>assigned,strictSameOrigin,readXyMachineLayout:async id=>{machineReads.push(id);if(xyFails)throw Error("unavailable");return [{slotCode:"021",vmsProductId:"P",productName:"Pepsi",currentQty:16,priceLyd:3}]},...connection,...gallery,...inspector,process:{env:configured?{AI_GATEWAY_API_KEY:fakeKey}:{}},console:{warn(){}},fetch:async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify(providerBody??{output_text:JSON.stringify({photoQuality:"good",observations:[{slotCode:"021",productId:"w",confidence:"high",visualEvidence:"Visible water label"}]})}),{status:providerStatus});}};
 const source=stripTypeScriptTypes(endpointSource).replace(/^import[\s\S]*?;\s*$/gm,"").replace(/\bexport /g,"");
 const api=new Function(...Object.keys(imports),source+"\nreturn {GET,POST};")(...Object.values(imports));return {...api,calls,machineReads,dbReads};
}
function request(origin="https://snacky.example"){
 const form=new FormData();form.set("photo",new File([new Uint8Array([1,2,3])],"photo.jpg",{type:"image/jpeg"}));form.set("machineId","attacker-machine");
 return new Request("https://snacky.example/api/route/photo-inspector",{method:"POST",headers:{origin},body:form});
}
test("real inspector diagnostics do not spend credits or reveal credentials",async()=>{
 const h=harness();const r=await h.GET(new Request("https://snacky.example"),context);const b=await r.json();
 assert.equal(r.status,200);assert.equal(b.configured,true);assert.equal(b.connectionVerified,false);assert.equal(h.calls.length,0);assert.equal(JSON.stringify(b).includes(fakeKey),false);
});
test("real inspector rejects inactive, unassigned, mismatched and closed visits before AI",async()=>{
 for(const opts of [{active:false},{assigned:false},{routeMismatch:true},{stopStatus:"completed"},{routeStatus:"cancelled"}]){const h=harness(opts);assert.equal((await h.POST(request(),context)).status,403);assert.equal(h.calls.length,0);}
 const h=harness();assert.equal((await h.POST(request("https://attacker.example"),context)).status,403);assert.equal(h.calls.length,0);assert.equal(h.dbReads.length,0);
});
test("real inspector reads only assigned machine and returns water-vs-Pepsi mismatch",async()=>{
 const h=harness();const r=await h.POST(request(),context);const b=await r.json();
 assert.equal(r.status,200);assert.equal(b.reviewOnly,true);assert.equal(b.connectionVerified,true);assert.equal(b.results[0].status,"possible_mismatch");assert.equal(b.results[0].xyQuantity,16);assert.deepEqual(h.machineReads,[machineId,"vendor-machine"]);
 assert.equal(h.calls.length,1);assert.equal(JSON.parse(h.calls[0].options.body).store,false);assert.equal(JSON.stringify(b).includes(fakeKey),false);
});
test("real inspector fails closed without retry when XY, credentials, provider, or JSON fail",async()=>{
 for(const opts of [{configured:false},{xyFails:true},{providerStatus:402},{providerStatus:429},{providerBody:{output_text:"invalid"}}]){
  const h=harness(opts);const r=await h.POST(request(),context);const b=await r.json();
  assert.equal(b.ok,false);assert.ok(r.status>=400);assert.equal("results" in b,false);assert.equal(h.calls.length,opts.configured===false||opts.xyFails?0:1);
 }
});
