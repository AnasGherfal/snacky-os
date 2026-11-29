import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {compareFinalXyReadback,normalizeFinalXySelections,findFilledProductShortfalls} from "../src/lib/operator-xy-final-review.ts";
import {getStopCompletionReadiness} from "../src/lib/operator-stop-readiness.ts";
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
test("final machine review required for the new stop flow but existing callers remain compatible",()=>{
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
 assert.match(page,/finalReviewDecision.kind==="readback"/);assert.match(page,/finalMachineReviewRequired: true/);
 assert.match(page,/if \(selections.length && finalReviewDecision.kind==="exception"\)/);
 assert.match(page,/offlineNote:finalReviewDecision.reason/);
});

test("a forgotten 3-to-16 update is flagged without guessing the sales history or placement",()=>{
 const filled=[{productId:"water",quantity:13}];
 assert.deepEqual(findFilledProductShortfalls(filled,[{productId:"water",currentQty:3}]),[{productId:"water",filledQty:13,finalQty:3}]);
 assert.deepEqual(findFilledProductShortfalls(filled,[{productId:"water",currentQty:7},{productId:"water",currentQty:9}]),[]);
 assert.deepEqual(findFilledProductShortfalls(filled,[{productId:"chips",currentQty:16}]),[{productId:"water",filledQty:13,finalQty:0}]);
});
