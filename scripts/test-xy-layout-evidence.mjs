import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {buildXyLayoutEvidence,hasXyAssignedProduct,xyEvidenceCode} from "../src/lib/xy-layout-evidence.ts";
const slot=(slotCode,vmsProductId,currentQty=16,capacity=16)=>({slotCode,vmsProductId,currentQty,capacity});
test("HTMall missing selections stay visible as evidence, even when not returned by XY",()=>{
 const rows=[slot("021","maestro"),slot("022","0000",255,255),slot("024","snickers"),slot("025","milka"),slot("027","kitkat")];
 const history=[{slotCode:"22",date:"2026-05-31"},{slotCode:"023",date:"2026-05-31"},{slotCode:"026",date:"2026-05-31"}];
 const result=buildXyLayoutEvidence(rows,["021","024","025","027"],[],history,"complete");
 assert.equal(result.assignedCount,4);assert.equal(result.reportedCount,5);
 assert.deepEqual(result.review.map(row=>[row.slotCode,row.state,row.lastShipmentDate]),[["022","unassigned","2026-05-31"],["023","missing_from_read","2026-05-31"],["026","missing_from_read","2026-05-31"]]);
 assert.equal(result.review[0].currentQty,255);assert.equal(result.review[1].currentQty,null);
});
test("sparse machine codes are not expanded into a sequence or transferred between machines",()=>{
 const rows=["001","003","005","007","009"].map(code=>slot(code,"chips"));
 const result=buildXyLayoutEvidence(rows,rows.map(row=>row.slotCode),[]);
 assert.deepEqual(result.review,[]);assert.equal(result.assignedCount,5);
 const knownAbsent=buildXyLayoutEvidence([...rows,slot("002","0000",255,255)],["001","003"],["002"]);
 assert.deepEqual(knownAbsent.review,[]);assert.deepEqual(knownAbsent.confirmedAbsentCodes,["002"]);
});
test("a real zero-stock assigned lane remains assigned and a hidden assigned lane is a conflict",()=>{
 const result=buildXyLayoutEvidence([slot("21","water",0,16),slot("022","chips",2,16),slot("023",null,3,16)],["021","023"],["022"]);
 assert.equal(result.assignedCount,1);
 assert.equal(result.review.find(row=>row.slotCode==="022").state,"hidden_configured_conflict");
 assert.equal(result.review.find(row=>row.slotCode==="023").previouslyConfigured,true);
 assert.equal(hasXyAssignedProduct("000000"),false);
 assert.equal(xyEvidenceCode("022"),"022");
});
test("route and endpoint display live evidence without adding any write path",()=>{
 const read=p=>fs.readFileSync(p,"utf8");
 const api=read("src/app/api/operator/routes/[id]/stops/[stopId]/xy-live-layout/route.ts");
 const page=read("src/app/operator/routes/[id]/stops/[stopId]/page.tsx");
 assert.match(api,/readXyMachineLayout/);
 assert.match(api,/eq\("mapped_machine_id", stop.machine_id\)/);
 assert.match(api,/Goods Shipped/);
 assert.match(api,/layoutEvidence/);
 assert.doesNotMatch(api,/\.(?:insert|update|delete|upsert)\(/);
 assert.match(page,/<MachineLayoutEvidence/);
 assert.match(page,/configuredRead/);
});
