import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {isRouteScopeId} from "../src/lib/route-scope-id.ts";

const routeId="33dfbbc6-69cc-49a4-b747-b24a7af3773a";
const stopId="10f23e8f-9122-fe58-91b4-43dbbfb34040";
const machineId="91ddbc7e-8ea1-44c0-b0dc-82e4883a1836";
const context={params:Promise.resolve({id:routeId,stopId})};
const proofPath=routeId+"/compressor/"+stopId+"-proof.jpg";
const source=fs.readFileSync(new URL("../src/app/api/operator/routes/[id]/stops/[stopId]/safety-check/route.ts",import.meta.url),"utf8");
function harness({assigned=true,mismatched=false,authenticated=true}={}){
 let saved=null,writes=0;
 const reads=[];
 const rows={routes:{id:routeId,operator_id:"operator",status:"in_progress"},route_stops:{id:stopId,route_id:mismatched?"other":routeId,machine_id:machineId,status:"picked"}};
 const db={from(table){
  reads.push(table);
  const q={select(){return q},eq(key,value){assert.equal(value,table==="routes"?routeId:stopId);return q},async maybeSingle(){return {data:table==="route_stop_safety_checks"?saved:rows[table],error:null}},upsert(row,options){assert.equal(table,"route_stop_safety_checks");assert.deepEqual(options,{onConflict:"route_stop_id"});assert.equal(row.route_id,routeId);assert.equal(row.route_stop_id,stopId);assert.equal(row.machine_id,machineId);saved={id:"proof",...row};writes++;return q},async single(){return {data:saved,error:null}}};return q;
 }};
 const imports={isRouteScopeId,revalidatePath:()=>{},NextResponse:{json:(body,init)=>new Response(JSON.stringify(body),init)},getAuthAccessToken:async()=>authenticated?"test":null,getCurrentProfile:async()=>authenticated?{id:"user",team_member_id:"operator"}:null,canAccessOperatorRoute:()=>assigned,buildOperatorRouteAccessContext:async()=>({}),getSupabaseAdminClient:()=>db,getSupabaseServerClient:()=>db};
 const code=stripTypeScriptTypes(source).replace(/^import[\s\S]*?;\s*$/gm,"").replace(/\bexport /g,"");
 return {...new Function(...Object.keys(imports),code+"\nreturn {GET,POST};")(...Object.values(imports)),reads,get writes(){return writes}};
}
const request=(payload)=>new Request("https://snacky.example/safety-check",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
test("actual compressor endpoint loads and saves evidence on the exact affected HTMall stop",async()=>{
 const h=harness();
 const before=await h.GET(new Request("https://snacky.example/safety-check"),context);
 assert.equal(before.status,200);assert.equal((await before.json()).confirmed,false);
 const response=await h.POST(request({compressorConfirmed:true,proofPhotoPath:proofPath,proofPhotoOriginalName:"image.jpg"}),context);
 assert.equal(response.status,200);assert.equal((await response.json()).confirmed,true);assert.equal(h.writes,1);
 const after=await h.GET(new Request("https://snacky.example/safety-check"),context);
 const body=await after.json();assert.equal(body.confirmed,true);assert.equal(body.proof.proof_photo_path,proofPath);
});
test("HTMall scope fix retains authorization, scope matching and mandatory compressor evidence",async()=>{
 for(const [options,status] of [[{assigned:false},403],[{mismatched:true},404],[{authenticated:false},401]]){
  const h=harness(options);assert.equal((await h.POST(request({compressorConfirmed:true,proofPhotoPath:proofPath}),context)).status,status);assert.equal(h.writes,0);
 }
 const h=harness();
 assert.equal((await h.POST(request({compressorConfirmed:true}),context)).status,400);
 assert.equal((await h.POST(request({compressorConfirmed:false,proofPhotoPath:proofPath}),context)).status,400);
 assert.equal((await h.POST(request({compressorConfirmed:true,proofPhotoPath:proofPath}),{params:Promise.resolve({id:routeId,stopId:"invalid"})})).status,400);
 assert.equal(h.writes,0);
});
