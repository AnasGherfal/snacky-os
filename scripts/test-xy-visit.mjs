import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {visitLanes} from "../src/lib/xy-visit.ts";
import * as rules from "../src/lib/xy-product-change-quantity.ts";

const label={id:"p",slot_code:"034",target_product_id:"x",target_vms_product_id:"0011",target_stock_qty:7,final_qty:8,target_price_lyd:6,status:"pending",created_at:"2026-12-20T21:04Z"};
const count={slot_code:"034",target_qty:8,update_stock:true,product_request_id:"p",status:"pending"};
const products=[{id:"x",name:"X!R",current_selling_price_lyd:6}];
test("034 restored request stays separate from MaxFly and verification requires both steps",()=>{
 const fresh=()=>visitLanes(JSON.parse(JSON.stringify({labels:[label],counts:[count],products})))[0];
 assert.equal(fresh().requested.productName,"X!R");
 assert.equal(fresh().requested.finalQty,8);
 assert.equal(fresh().parent.id,"p");
 for(const [first,last,state] of [["verified","pending","pending"],["pending","verified","pending"],["verified","verified","verified"],["conflict","pending","conflict"]]){
  assert.equal(visitLanes({labels:[{...label,status:first}],counts:[{...count,status:last}],products})[0].state,state);
 }
});
test("033 offline and 037 delayed readback remain independent",()=>{
 const lanes=visitLanes({labels:[{...label,slot_code:"033",last_error:"offline"},{...label,slot_code:"037",target_product_id:"v",target_price_lyd:4}],counts:[],products:[...products,{id:"v",name:"vitrac"}]});
 assert.deepEqual(lanes.map(r=>[r.code,r.state,r.requested.productName]),[["033","offline","X!R"],["037","pending","vitrac"]]);
});

// Exercise the actual worker with in-memory PostgREST and XY transports.
const source=stripTypeScriptTypes(readFileSync("src/lib/xy-stop-quantity-sync.ts","utf8")).replace(/^import .*$/gm,"").replace("export async","async");
function fixture(overrides={},parent="verified"){
 const row={id:"q",route_id:"r",route_stop_id:"s",machine_id:"m",slot_code:"034",status:"pending",attempt_count:0,
  vms_machine_id:"v",product_request_id:"p",expected_vms_product_id:"0011",expected_xy_qty:7,target_qty:8,max_capacity:8,
  update_stock:true,apply_immediately:true,dispatch_started_at:null,target_price_lyd:null,expected_price_lyd:null,...overrides};
 const lane={slotCode:"034",currentQty:7,capacity:8,priceLyd:6,vmsProductId:"0011"};
 const calls=[];
 const db={from(table){
  const matches=[],items=table==="xy_stop_quantity_syncs"?[row]:table==="route_stops"?[{id:"s",machine_id:"m",route_id:"r",status:"completed"}]:
   table==="machines"?[{id:"m",vms_machine_id:"v"}]:table==="xy_pending_slot_changes"?[{...label,route_stop_id:"s",machine_id:"m",status:parent}]:[];
  let change,single=false;
  const api={select(){return api},update(v){change=v;return api},maybeSingle(){single=true;return api},
    eq(k,v){matches.push(r=>r[k]===v);return api},neq(k,v){matches.push(r=>r[k]!==v);return api},is(k,v){return api.eq(k,v)},
    gt(){matches.push(()=>false);return api},lte(){return api},or(){return api},order(){return api},limit(){return api},
    then(resolve){const found=items.filter(r=>matches.every(f=>f(r)));if(change)found.forEach(r=>Object.assign(r,change));
     resolve({data:structuredClone(single?found[0]:found)});}};
  return api;
 }};
 const xy={read:async()=>[{...lane}],send:async()=>({accepted:true}),verify:async()=>({verified:false})};
 const deps={...rules,getSupabaseAdminClient:()=>db,readXyMachineLayout:()=>xy.read(),
  setXySlotProduct:async input=>{calls.push(input);return xy.send()},verifyXySlot:()=>xy.verify()};
 const run=Function(...Object.keys(deps),source+";return retryPendingStopXyQuantities")(...Object.values(deps));
 return {run,row,lane,calls,xy};
}
test("pending and conflicting replacements never publish stock",async()=>{
 for(const parent of ["pending","conflict"]){
  const f=fixture({},parent);await f.run();assert.equal(f.calls.length,0);assert.equal(f.row.status,parent);
 }
});
test("concurrent workers and repeated saved count after sale never send twice",async()=>{
 const f=fixture(); await Promise.all([f.run(),f.run()]);assert.equal(f.calls.length,1);
 await f.run();assert.equal(f.calls.length,1);assert.equal(f.row.status,"pending");
 f.lane.currentQty=8;await f.run();assert.equal(f.row.status,"verified");
});
test("intervening sale blocks count but price-only update preserves live quantity",async()=>{
 const f=fixture();f.lane.currentQty=6;await f.run();assert.equal(f.calls.length,0);assert.equal(f.row.status,"conflict");
 const p=fixture({update_stock:false,target_price_lyd:4,expected_price_lyd:6,product_request_id:null});
 p.lane.currentQty=5;await p.run();assert.equal(p.calls[0].stockQty,5);assert.equal(p.calls[0].priceLyd,4);
});
test("offline rejection retries after reconnect, unknown delivery only checks",async()=>{
 const f=fixture();f.xy.send=async()=>({accepted:false,httpStatus:200,message:"设备不在线"});await f.run();
 f.xy.send=async()=>{throw Error("connection lost")};await f.run();await f.run();assert.equal(f.calls.length,2);
 f.lane.currentQty=8;await f.run();assert.equal(f.row.status,"verified");
});
test("second read catches sales during slow first read",async()=>{
 const f=fixture();let qty=7;f.xy.read=async()=>[{...f.lane,currentQty:qty--}];await f.run();
 assert.equal(f.calls.length,0);assert.equal(f.row.status,"pending");
});
test("stop status refuses expired sessions before loading any route",()=>{
 const api=readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/route.ts","utf8").split("export async function GET(")[1].split("export async function POST(")[0];
 const guard=api.indexOf("if (!accessToken || !profile)");
 assert.ok(guard>=0 && guard<api.indexOf('.from("routes")'));
 assert.ok(api.indexOf("canAccessOperatorRoute(")<api.indexOf('get("xyStatus")'));
 assert.match(api,/status:401/);
});

test("a repeatedly offline lane waits longer without losing its queued count",async()=>{
 const f=fixture({attempt_count:8});
 f.xy.send=async()=>({accepted:false,httpStatus:200,message:"设备不在线"});
 const before=Date.now();
 await f.run();
 assert.equal(f.row.status,"pending");
 assert.equal(f.row.dispatch_started_at,null);
 assert.ok(Date.parse(f.row.next_attempt_at) >= before+15*60_000);
});
