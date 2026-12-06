import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {queuedProductReadbackMatches,isSafeStockPreservingQueuedRelabel,isRetryableXyProductResponse,stockPreservingRecoveryQuantity} from "../src/lib/xy-product-change-quantity.ts";
const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
const item={previous_stock_qty:7,target_stock_qty:7,target_vms_product_id:"0001",target_price_lyd:5,smart_route_swap:false,physical_change_confirmed:false,lane_disabled_confirmed:false,zero_stock_relabel:false};
const lane={vmsProductId:"0001",priceLyd:5,currentQty:2,capacity:16};
test("Elite Future School relabel is verified when SKU and price match after sales; no old stock restored",()=>{
 assert.equal(isSafeStockPreservingQueuedRelabel(item),true);
 assert.equal(queuedProductReadbackMatches(item,lane,true),true);
 assert.equal(queuedProductReadbackMatches(item,{...lane,currentQty:10},true),true);
 assert.equal(queuedProductReadbackMatches(item,lane,false),false);
 assert.equal(queuedProductReadbackMatches(item,{...lane,currentQty:7},false),true);
 for(const bad of [{priceLyd:3},{priceLyd:null},{vmsProductId:"0096"},{currentQty:null},{currentQty:-1},{currentQty:17},{capacity:0}])assert.equal(queuedProductReadbackMatches(item,{...lane,...bad},true),false);
});
test("uncertain delivery responses retain a retry; definitive invalid requests are not replayed",()=>{
 for(const status of [408,425,429,500,502,503,504])assert.equal(isRetryableXyProductResponse({httpStatus:status}),true);
 assert.equal(isRetryableXyProductResponse({httpStatus:200,message:"设备不在线"}),true);
 assert.equal(isRetryableXyProductResponse({httpStatus:400,message:"invalid product"}),false);
});
test("normal product write reserves one durable intent before contacting XY",()=>{
 const api=read("src/app/api/operator/routes/[id]/stops/[stopId]/xy-slot-product/route.ts");
 assert.ok(api.indexOf('const {data: reserved,error: reserveError}')<api.indexOf('write = await setXySlotProduct'));
 assert.equal((api.match(/from\("xy_pending_slot_changes"\)\.insert\(/g)??[]).length,1);
 assert.match(api,/next_attempt_at: new Date\(Date.now\(\)\+10\*60_000\)/);
 assert.match(api,/No XY command sent/);
 assert.match(api,/XY response is uncertain; automatic verification will continue/);
 assert.match(api,/verification=\{verified:false,state:null\}/);
 assert.match(api,/settleReserved\("verified",null\)/);
});
test("background retry never restores an old count after the target product arrives",()=>{
 const worker=read("src/lib/xy-pending-slot-changes.ts");
 const target=worker.slice(worker.indexOf("if (before.vmsProductId === item.target_vms_product_id)"),worker.indexOf("const recoveryQty = safePreserveStockRelabel"));
 assert.match(target,/queuedProductReadbackMatches\(item,before,safePreserveStockRelabel\)/);
 assert.doesNotMatch(target,/setXySlotProduct/);
 assert.match(target,/await setState\("pending"/);
 assert.match(worker,/before.currentQty !== item.previous_stock_qty/);
 assert.match(worker,/newerStops/);
 assert.match(worker,/mappings\?\?\[\]/);
 assert.match(worker,/isRetryableXyProductResponse\(write\)/);
 assert.match(worker,/XY lane data temporarily incomplete or ambiguous/);
});

test("repair uses current stock when SKU/price are wrong, and refuses unknown SKU or unsafe data",()=>{
 const requested={...item,previous_vms_product_id:"0096"};
 assert.equal(stockPreservingRecoveryQuantity(requested,{...lane,priceLyd:3}),2);
 assert.equal(stockPreservingRecoveryQuantity(requested,{...lane,vmsProductId:"0096",currentQty:11,priceLyd:3}),11);
 assert.equal(stockPreservingRecoveryQuantity(requested,{...lane,currentQty:0}),0);
 for(const bad of [{vmsProductId:"9999"},{currentQty:null},{currentQty:17},{capacity:0},{priceLyd:null}])assert.equal(stockPreservingRecoveryQuantity(requested,{...lane,...bad}),null);
});
test("post-refill scan reopens current verified commands, but never sends XY writes itself",()=>{
 const scan=read("src/lib/xy-post-refill-recovery.ts"), cron=read("src/app/api/cron/xy-vms/route.ts"),worker=read("src/lib/xy-pending-slot-changes.ts");
 assert.match(cron,/await recoverRecentXyConfiguration\(\)/);
 assert.match(scan,/status:"pending"/);
 assert.match(scan,/row.status!=="verified"&&row.status!=="conflict"/);
 assert.match(scan,/seen.has\(k\)/);
 assert.match(scan,/observedAt<=referenceAt/);
 assert.match(scan,/newer.data/);
 assert.doesNotMatch(scan,/setXySlotProduct\(/);
 assert.match(worker,/stockQty: desiredQty/);
 assert.match(worker,/expectedStockQty: desiredQty/);
 assert.match(worker,/fresh.currentQty!==before.currentQty/);
});
