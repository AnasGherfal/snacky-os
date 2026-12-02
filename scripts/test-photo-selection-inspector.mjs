import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {compareInspectorObservations} from "../src/lib/xy-photo-selection-inspector.ts";
const slots=[{slotCode:"021",vmsProductId:"P",productName:"Pepsi",currentQty:16,priceLyd:3},{slotCode:"023",vmsProductId:"W",productName:"Water",currentQty:9,priceLyd:2}];
const catalog=[{id:"p",name:"Pepsi",vendorIds:["P"]},{id:"w",name:"Water",vendorIds:["W"]}];
const found=(slotCode,productId,confidence="high")=>({slotCode,productId,confidence,visualEvidence:"Visible printed label and packaging"});
test("water physically visible in Pepsi selection is proposed as mismatch without changing quantity or price",()=>{
 const result=compareInspectorObservations([found("021","w"),found("023","w")],slots,catalog,"good");
 assert.deepEqual(result.results.map(r=>r.status),["possible_mismatch","match"]);
 assert.equal(result.results[0].xyQuantity,16);assert.equal(result.results[0].xyPrice,3);
});
test("missing, duplicate, uncertain or invented selection never marked a match",()=>{
 const result=compareInspectorObservations([found("021","p"),found("021","w"),found("022","p"),found("023","w","medium")],slots,catalog,"partial");
 assert.deepEqual(result.results.map(r=>r.status),["needs_review","needs_review"]);assert.equal(result.rejected,2);
 assert.equal(compareInspectorObservations([],slots,catalog,"good").results[0].status,"not_seen");
 assert.equal(compareInspectorObservations([found("021","p")],slots,catalog,"unreadable").results[0].status,"not_seen");
});
test("unmapped vendor product is review only",()=>{assert.equal(compareInspectorObservations([found("021","w")],[{...slots[0],vmsProductId:"unknown"}],catalog,"good").results[0].status,"needs_review");});
test("pilot is owner only, real XY read, strict schema and has no machine or inventory writes",()=>{
 const api=fs.readFileSync("src/lib/owner-photo-inspection.ts","utf8");
 const legacy=fs.readFileSync("src/app/api/admin/xy-photo-selection-inspector/route.ts","utf8");
 const ownerPage=fs.readFileSync("src/app/admin/photo-inspection/page.tsx","utf8");
 assert.match(legacy,/SNACKY_ENABLE_QA_LAB/);assert.match(ownerPage,/hasRole\(profile,"owner"\)/);
 assert.match(api,/hasRole\(profile,"owner"\)/);assert.match(api,/strictSameOrigin/);assert.match(api,/readXyMachineLayout/);assert.match(api,/store:false/);assert.match(api,/strict:true/);
 assert.doesNotMatch(api,/setXySlotProduct\(|\.update\(|\.insert\(|\.upsert\(|\.delete\(/);
 assert.match(api,/Never infer codes by counting visible columns/);
 assert.match(api,/references\.sheets\.map/);assert.match(api,/prepareFinalXyReadback/);
});
