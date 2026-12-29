import assert from "node:assert/strict";
import test from "node:test";
import {buildProductEconomics,reviewLaneMix,justifiesExtraLane} from "../src/lib/merchandising-review.ts";
const lane=(slotCode,overrides={})=>({machineId:"m",machineName:"Khalij",slotCode,productId:"slow",productName:"Slow",currentQty:4,capacity:7,productLaneCount:3,originalAvailable:20,remainingCapacity:14,protectedTarget:7,...overrides});
const candidate=(slotCode,productId="fast",overrides={})=>({machineId:"m",slotCode,productId,productName:productId,available:20,observations:3,explicitAllowed:false,localDailyRate:8,...overrides});
const economy=new Map([["m:slow",{dailyUnits:1,dailyProfit:2,reportDays:27}],["m:fast",{dailyUnits:8,dailyProfit:12,reportDays:27}],["m:return",{dailyUnits:3,dailyProfit:5,reportDays:27}]]);
const lanes=[lane("01"),lane("02"),lane("03"),lane("04",{productId:"fast",productName:"Fast",productLaneCount:1,protectedTarget:7})];
const intervals=new Map([["m",1]]);
test("suggest extra lane for constrained strong seller without editing occupied stock",()=>{
 const review=reviewLaneMix(lanes,[candidate("01")],economy,intervals,[]);
 assert.equal(review.length,1);
 assert.equal(review[0].kind,"expand_seller");
 assert.equal(review[0].currentQty,4);
 assert.equal(review[0].quantity,7);
});
test("returning profitable SKU is advisory and requires exact fit or explicit permission",()=>{
 assert.equal(reviewLaneMix(lanes,[candidate("01","return")],economy,intervals,[])[0].kind,"return_product");
 assert.deepEqual(reviewLaneMix(lanes,[candidate("01","return",{observations:0})],economy,intervals,[]),[]);
});
test("do not sacrifice sole lane, unknown history or insufficient source capacity",()=>{
 assert.deepEqual(reviewLaneMix([lane("01",{productLaneCount:1})],[candidate("01")],economy,intervals,[]),[]);
 assert.deepEqual(reviewLaneMix(lanes,[candidate("01","unknown")],economy,intervals,[]),[]);
 assert.deepEqual(reviewLaneMix(lanes.map(l=>({...l,protectedTarget:21})),[candidate("01")],economy,intervals,[]),[]);
});
test("existing automatic change reduces spare capacity for review and prevents duplicate lane",()=>{
 const change={machineId:"m",machineName:"Khalij",slotCode:"01",fromProductId:"slow",fromProductName:"Slow",toProductId:"other",toProductName:"Other",currentQty:0,quantity:7,mode:"empty_lane",reason:""};
 const review=reviewLaneMix(lanes,[candidate("01"),candidate("02"),candidate("03","return")],economy,intervals,[change]);
 assert.equal(review.length,1);
 assert.notEqual(review[0].slotCode,"01");
});
test("monthly report weights normalize missing months and skip insufficient evidence",()=>{
 const rows=[{machineId:"m",productId:"fast",month:"2026-12-01",days:20,units:200,profit:300},{machineId:"m",productId:"fast",month:"2026-11-01",days:30,units:600,profit:900},{machineId:"m",productId:"new",month:"2026-12-01",days:5,units:10,profit:20}];
 const result=buildProductEconomics(rows,"2026-12-01");
 assert.deepEqual(result.get("m:fast"),{dailyUnits:14,dailyProfit:21,reportDays:50});
 assert.equal(result.has("m:new"),false);
});

test("one missing unit never justifies changing another lane",()=>{
 for(const capacity of [7,8,16])assert.equal(justifiesExtraLane(28,29,capacity),false);
});
test("mixed physical lanes are considered by their actual capacity",()=>{
 const total=7+8+16;
 assert.equal(total,31);
 assert.equal(justifiesExtraLane(total,35,7),true);
 assert.equal(justifiesExtraLane(total,35,8),true);
 assert.equal(justifiesExtraLane(total,35,16),false);
});
test("recommend whole candidate lane using verified product-specific capacity",()=>{
 const review=reviewLaneMix(lanes,[candidate("01","fast",{verifiedCapacity:8})],economy,intervals,[]);
 assert.equal(review[0].quantity,8);
 assert.equal(review[0].currentProductCapacity,7);
 assert.equal(review[0].proposedProductCapacity,15);
 assert.equal(review[0].forecastTarget,20);
});
test("do not recommend an extra lane with insufficient warehouse stock",()=>{
 assert.deepEqual(reviewLaneMix(lanes,[candidate("01","fast",{verifiedCapacity:8,available:7})],economy,intervals,[]),[]);
});
