import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildRefillCoverageReviews } from "../src/lib/refill-coverage-review.ts";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(repoRoot, "src/app/routes/new/RouteCreateForm.tsx"), "utf8");

test("editing a route product quantity keeps that product in the same manual-item position", () => {
  assert.match(source, /const existingIndex = current\.findIndex/);
  assert.match(source, /next\[existingIndex\] = \{ \.\.\.next\[existingIndex\], quantity: safeQuantity \}/);
  assert.doesNotMatch(source, /const next = current\.filter\(\(item\) => !\(item\.machineId === machineId && item\.productId === productId\)\)[\s\S]{0,220}next\.push/);
});

test("machine picker shows every verified XY product by default, without making full lanes into pickup recommendations", () => {
  assert.match(source, /const machineProductsToLoad = useMemo/);
  assert.match(source, /candidate\.recommendedQty > 0 \|\| candidate\.selectedQty > 0 \|\| candidate\.sourceKinds\.has\("planogram"\)/);
  assert.doesNotMatch(source, /otherConfiguredMachineProducts/);
  assert.match(source, /if \(!manualSearchQuery\) return machineProductsToLoad/);
  assert.match(source, /return products[\s\S]*\.filter\(\(product\) => productMatchesSearch/);
  assert.match(source, /Products in this machine · refill quantities/);
  assert.match(source, /Search results/);
});

test("machine-specific signals label products without changing the catalog order", () => {
  assert.match(source, /candidate\.sourceKinds\.has\("planogram"\)/);
  assert.match(source, /candidate\.recommendedQty > 0/);
  assert.match(source, /comparePickupProductRows/);
  assert.doesNotMatch(source, /selectedDifference = b\.selectedQty/);
  assert.doesNotMatch(source, /recommendationDifference = b\.recommendedQty/);
});

test("quantities are edited inline without expanding every product into a large card", () => {
  assert.match(source, /data-route-product-id=\{candidate\.product\.id\}/);
  assert.match(source, /aria-label=\{tr\(locale, `\$\{candidate\.product\.name\} quantity`/);
  assert.match(source, /setDesiredManualQty\(selectedManualMachineId, candidate\.product\.id, selectedQty \+ 1\)/);
  assert.match(source, /candidate\.lanes\.length \? \([\s\S]*<details/);
  assert.match(source, /Use \$\{candidate\.recommendedQty\}/);
});

test("non-blocking planning warnings are consolidated instead of stacked", () => {
  assert.match(source, /const planningWarnings = Array\.from\(new Set/);
  assert.match(source, /Planning notice/);
  assert.doesNotMatch(source, /availabilityWarnings\.map\(\(warning\) => <li key=\{warning\}>/);
});

test("normal quantity clamping does not throw a global route-builder warning", () => {
  const start = source.indexOf("const setDesiredManualQty");
  const end = source.indexOf("const addProductQty", start);
  const block = source.slice(start, end);
  assert.match(block, /const safeTotal = Math\.min/);
  assert.doesNotMatch(block, /Only \$\{availableForMachine\} units remain/);
});


test("full but configured XY products remain visible instead of being hidden in another accordion", () => {
  assert.match(source, /Assigned in XY · no refill suggested/);
  assert.match(source, /All configured XY products stay visible/);
  assert.match(source, /candidate\.slotCodes\.size > 0/);
  assert.doesNotMatch(source, /Other products already configured in this machine/);
});


test("Istiklal water: 24 verified capacity, 8 stock, 16 headroom, recurring larger pickups",()=>{
 const stock=[4,3,1].map((current_qty,i)=>({machine_id:"istiklal",product_id:"water",slot_code:String(46+i).padStart(3,"0"),capacity:8,current_qty}));
 stock.push({machine_id:"istiklal",product_id:"water",slot_code:"VMS-2",capacity:60,current_qty:0});
 const pickups=[50,72,72,108,95,96].map((picked_quantity,i)=>({machine_id:"istiklal",product_id:"water",route_stop_id:String(i),picked_quantity,route:{route_date:`2026-12-0${8-i}`}}));
 const result=buildRefillCoverageReviews(stock,pickups);
 assert.equal(result.length,1);assert.equal(result[0].capacity,24);assert.equal(result[0].stock,8);assert.equal(result[0].xyNeed,16);assert.equal(result[0].latestPickup,50);assert.equal(result[0].medianPickup,84);assert.equal(result[0].aboveCapacityVisits,6);
 assert.equal(buildRefillCoverageReviews(stock,pickups.slice(0,1)).length,0);
});
test("coverage review counts full lanes and deduplicates normalized codes and per-stop pickup lines",()=>{
 const stock=[{machine_id:"school",product_id:"water",slot_code:"001",capacity:8,current_qty:8},{machine_id:"school",product_id:"water",slot_code:"1",capacity:8,current_qty:8},{machine_id:"school",product_id:"water",slot_code:"002",capacity:8,current_qty:3}];
 const pickups=[{route_stop_id:"a",picked_quantity:10},{route_stop_id:"a",picked_quantity:9},{route_stop_id:"b",picked_quantity:20}].map(row=>({...row,machine_id:"school",product_id:"water",route:{route_date:"2026-12-01"}}));
 const [r]=buildRefillCoverageReviews(stock,pickups);assert.equal(r.capacity,16);assert.equal(r.xyNeed,5);assert.equal(r.visits,2);assert.equal(r.aboveCapacityVisits,2);
 assert.ok(source.includes("setDesiredManualQty(review.machineId,review.productId,review.latestPickup)"));
 assert.ok(source.includes("Historical pickups are not verified refill quantities."));
});
