import assert from "node:assert/strict";
import test from "node:test";
import {findAssortmentOpportunities} from "../src/lib/assortment-opportunities.ts";
const lane=(slotCode="019",overrides={})=>({machineId:"khalij",machineName:"Khalij",slotCode,productId:"green",productName:"Green Hot",currentQty:0,capacity:7,productLaneCount:1,originalAvailable:0,remainingCapacity:0,protectedTarget:7,...overrides});
const candidate=(slotCode="019",productId="nacho",overrides={})=>({machineId:"khalij",slotCode,productId,productName:productId,available:90,observations:7,explicitAllowed:false,localDailyRate:2,...overrides});
test("reintroduce proven product in an empty lane when original unavailable",()=>{
 const result=findAssortmentOpportunities([lane()],[candidate()]);
 assert.equal(result[0].mode,"empty_lane");
 assert.equal(result[0].quantity,7);
});
test("occupied lane only receives an owner review suggestion",()=>{
 const result=findAssortmentOpportunities([lane("019",{currentQty:4})],[candidate()]);
 assert.equal(result[0].mode,"owner_review");
});
test("never recommend unverified fit or a product already configured",()=>{
 assert.deepEqual(findAssortmentOpportunities([lane()],[candidate("019","nacho",{observations:0})]),[]);
 assert.deepEqual(findAssortmentOpportunities([lane(),lane("020",{productId:"nacho"})],[candidate()]),[]);
});
test("retain protected capacity of an available seller across all proposed changes",()=>{
 const lanes=[lane("017",{productId:"blue",productLaneCount:3,originalAvailable:100,remainingCapacity:14,protectedTarget:12}),lane("019",{productId:"blue",productLaneCount:3,originalAvailable:100,remainingCapacity:14,protectedTarget:12})];
 const result=findAssortmentOpportunities(lanes,[candidate("017","red"),candidate("019","nacho")]);
 assert.equal(result.filter(x=>x.mode==="empty_lane").length,1);
});
test("unknown local demand uses a small trial only",()=>{
 const result=findAssortmentOpportunities([lane()],[candidate("019","nacho",{localDailyRate:0})]);
 assert.equal(result[0].quantity,3);
});
test("at most one introduction per product per machine",()=>{
 const result=findAssortmentOpportunities([lane("017"),lane("019")],[candidate("017"),candidate("019")]);
 assert.equal(result.length,1);
});
