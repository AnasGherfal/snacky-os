import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { productSearch, shelfTotals } from "../src/lib/route-pickup-checklist.ts";
import { readyCounts, confirmedBatch } from "../src/lib/xy-count-batch.ts";
import { groupXyReview } from "../src/lib/xy-review.ts";
import { isRouteScopeId } from "../src/lib/route-scope-id.ts";
import { formatProductQuantity } from "../src/lib/product-quantity.ts";

test("Arabic pickup shows packed and loose units using the same case size as English", () => {
  const pack = { caseQuantity: 24 };
  const options = { compact: true, locale: "ar" };
  assert.equal(formatProductQuantity(0, pack, options), "0 وحدة");
  assert.equal(formatProductQuantity(25, pack, options), "صندوق واحد + 1 وحدة (الإجمالي 25)");
  assert.equal(formatProductQuantity(48, pack, options), "صندوقان (الإجمالي 48)");
  assert.equal(formatProductQuantity(72, pack, { ...options, includeTotal: false }), "3 صناديق");
  assert.equal(formatProductQuantity(25, pack, { compact: true }), "1 box + 1 unit (25 total)");
});

test("shelf summary preserves separate lines, checked IDs and zero counts", () => {
  const item = (id, qty) => ({ productId:"x", productName:"Water", confirmedQty:qty, routeStopItemId:id });
  const groups = [
    {routeStopId:"a", machineName:"Mall", items:[item("1",2), item("2",1)]},
    {routeStopId:"b", machineName:"University", items:[item("3",4), {...item("4",1),productId:"different"}]},
  ];
  const before = structuredClone(groups), ids = new Set(["1"]);
  assert.equal(shelfTotals(groups.slice(0,1),ids).length,0);
  const [x] = shelfTotals(groups,ids);
  assert.equal(x.units,7);
  assert.equal(x.remaining,5);
  assert.equal(x.stops.get("a").units,3);
  assert.deepEqual(groups,before);
  assert.deepEqual([...ids],["1"]);
  groups[1].items[0].confirmedQty=0;
  assert.equal(shelfTotals(groups,ids)[0].units,3);
});

test("search handles Arabic digits, English and Arabic product names without conflating variants", () => {
  for (const q of ["XIR zero","x!r zero","اكس اير زيرو","٠١٢٣"]) assert.ok(productSearch(q)(["X!R Zero","0123"]));
  assert.ok(!productSearch("XIR zero")(["X!R berry"]));
  assert.ok(productSearch("جو اون")(["GoOn Energy"]));
});

test("XY flags count a physical lane once per machine and route and keep conflict priority", () => {
  const row={route_id:"r",machine_id:"m",slot_code:"001",status:"pending",last_error:"Machine offline"};
  const groups=groupXyReview([row,{...row,status:"conflict"},{...row,slot_code:"002",status:"verified"},
    {...row,status:"cancelled",slot_code:"003"},{...row,route_id:"older"},{...row,machine_id:"other"}]);
  assert.equal(groups.length,3);
  assert.deepEqual([...groups[0].lanes],["001"]);
  assert.equal(groups[0].offline,true);
  assert.equal(groups[0].conflict,true);
});

const lane = code => ({slotCode:code,sourceState:"live",vmsProductId:"v",currentQty:2,capacity:8,priceLyd:4});
const input = () => ({lanes:[lane("001"),lane("002")],baseline:{"001":lane("001"),"002":lane("002")},
  quantities:{"001":0,"002":6},products:{},prices:{},statuses:{}});
test("ready counts exclude changed, stale, relabel, pending, price and duplicate selections",()=>{
  assert.deepEqual(readyCounts(input()).map(row=>row.finalQty),[0,6]);
  for(const change of [
    d=>d.prices["002"]=5, d=>d.products["002"]="new",d=>d.lanes[1].sourceState="last_imported",
    d=>d.baseline["002"].currentQty=1,d=>d.lanes[1].vmsProductId="other",d=>d.lanes.push(lane("0002")),
    d=>d.statuses["002"]={status:"pending"},d=>d.statuses["002"]={status:"saving"},d=>d.quantities["002"]=9,
  ]){
    const d=input(); change(d);
    assert.deepEqual(readyCounts(d).map(s=>s.slotCode),["001"]);
  }
  assert.equal(confirmedBatch({ok:true,queued:1,syncStatus:"pending"},2),false);
});

// Run the actual handler against isolated transports. No XY, database or auth network calls.
const code=stripTypeScriptTypes(readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/xy-final-quantities/route.ts","utf8"))
  .replace(/^import .*$/gm,"").replace("export async","async");
const id="11111111-1111-1111-1111-111111111111",stopId="22222222-2222-2222-2222-222222222222";
async function post({allowed=true,closed=false,offline=false,hidden=[],parent=[],live=input().lanes,fail=false}={}){
  const writes=[],jobs=[];
  const tables={ routes:{id,operator_id:"user",status:"in_progress"},
    route_stops:{id:stopId,route_id:id,machine_id:"m",status:closed?"completed":"in_progress"},
    machines:{id:"m",vms_machine_id:"v"},xy_pending_slot_changes:parent,xy_hidden_machine_selections:hidden};
  const client={from(table){
    let data=tables[table]??[],error=null;
    const api={select(){return api},eq(){return api},in(){return api},maybeSingle(){return api},
      upsert(rows){assert.equal(table,"xy_stop_quantity_syncs");writes.push(rows);data=rows;if(fail)error={message:"mock rejection"};return api},
      then(resolve){resolve({data,error})}};
    return api;
  }};
  const deps={NextResponse:Response,after:fn=>jobs.push(fn),isRouteScopeId,getAuthAccessToken:async()=>"session",
    getCurrentProfile:async()=>({id:"user"}),getSupabaseServerClient:()=>client,getSupabaseAdminClient:()=>client,
    buildOperatorRouteAccessContext:async()=>({}),canAccessOperatorRoute:()=>allowed,
    readXyMachineLayout:async()=>{if(offline)throw Error("offline");return live}};
  const run=Function(...Object.keys(deps),code+";return POST")(...Object.values(deps));
  const response=await run({json:async()=>({applyImmediately:true,liveCountsOnly:true,selections:readyCounts(input())})},{params:{id,stopId}});
  return {response,writes,jobs};
}
test("two confirmed counts enqueue together and leave XY verification pending",async()=>{
  const {response,writes,jobs}=await post();
  assert.equal(response.status,200);
  assert.equal(confirmedBatch(await response.json(),2),true);
  assert.equal(jobs.length,1);
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].map(r=>[r.target_qty,r.status,r.target_price_lyd]),[[0,"pending",null],[6,"pending",null]]);
});
test("failed validation on the second count leaves the first untouched",async()=>{
  for(const opts of [{allowed:false},{closed:true},{offline:true},{hidden:[{slot_code:"002"}]},{parent:[{slot_code:"002"}]},
    ...[{currentQty:1},{capacity:10},{priceLyd:5},{vmsProductId:"changed"}].map(change=>({live:[lane("001"),{...lane("002"),...change}]}))]){
    const {response,writes,jobs}=await post(opts);
    assert.equal(response.status,opts.allowed===false?403:409);
    assert.equal(writes.length+jobs.length,0);
  }
  const {response,jobs}=await post({fail:true});
  assert.equal(response.status,409);
  assert.equal(jobs.length,0);
});
