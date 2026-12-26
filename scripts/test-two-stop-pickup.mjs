import test from "node:test";
import assert from "node:assert/strict";
import { reviewPickup } from "../src/lib/pickup-review.ts";
import { pickupPlanSignature, restorePickupDraft } from "../src/lib/morning-pickup-refresh.ts";

const groups = ["mall", "university"].map(routeStopId => ({
  routeStopId, machineId: "machine-" + routeStopId,
  items: [{productId:"water", productName:"Water", confirmedQty:4, availableStorageQty:6}],
}));
const extra = {id:"extra", targetStopId:"mall", productId:"water", quantity:1, reason:"", notes:""};
const catalog = new Map([["water", {name:"Water", availableStorageQty:6}]]);

test("two stops share one stock balance, including extras and excluding unchecked destinations", () => {
  const both = reviewPickup(groups, [extra], catalog, true);
  assert.equal(both.totalUnits, 9);
  assert.deepEqual(both.shortages, [{id:"water", name:"Water", units:9, available:6, short:3}]);
  const one = reviewPickup(groups.slice(1), [extra], catalog, true);
  assert.equal(one.totalUnits, 4);
  assert.deepEqual([...one.unresolved], ["extra"]);
  assert.deepEqual(one.shortages, []);
  assert.equal(reviewPickup(groups, [extra], catalog, false).shortages.length, 0);
  assert.equal(reviewPickup(groups, [{...extra, quantity:0}], catalog, true).shortages[0].short, 2);
});

test("a missing product or unmapped destination needs review without silently moving the extra", () => {
  for (const row of [{...extra, productId:""}, {...extra, targetStopId:""} ,extra]) {
    const result = reviewPickup([{...groups[0], machineId:null}], [row], catalog, true);
    assert.equal(result.unresolved.has(row.id), true);
    assert.equal(result.totalUnits, 4);
  }
  assert.equal(extra.targetStopId, "mall");
});

test("a retry restores the same checked lines and submission ID only for an unchanged plan", () => {
  const items = groups.map(g => ({...g, routeStopItemId:g.routeStopId+"-line", productId:"water", requestedQty:4, alreadyPickedQty:0}));
  const draft = {version:2, touched:true, signature:pickupPlanSignature(items,"initial"),
    submissionId:"ca6fc162-af9f-44bf-88c7-8f58e279af90", morningCheckedAt:null,
    lines:items.map(row=>({id:row.routeStopItemId, quantity:4, reason:"", notes:""})),
    checkedIds:["mall-line"], selectedStopIds:["mall","university"], extras:[extra]};
  const saved=JSON.parse(JSON.stringify(draft));
  assert.deepEqual(restorePickupDraft(saved,items,"initial"),draft);
  assert.equal(restorePickupDraft(saved,items,"remaining"),null);
  for (const change of [{alreadyPickedQty:1},{machineId:"different"},{productId:"juice"},{requestedQty:2}]) {
    assert.equal(restorePickupDraft(saved,[items[0],{...items[1],...change}],"initial"),null);
  }
});
