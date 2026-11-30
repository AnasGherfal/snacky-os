import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("pickup confirmation requires the operator's real checklist", () => {
  const page = read("src/app/operator/routes/[id]/pick-list/page.tsx");
  const action = read("src/lib/direct-pickup-actions.ts");

  assert.match(page, /allSelectedPickupItemsChecked/);
  assert.match(page, /disabled=\{submitting \|\| locked \|\| confirmed \|\| !selectedStopIds\.length \|\| !stopGroups\.length \|\| !allSelectedPickupItemsChecked \|\| smartPlanning \|\| totalUnits<=0\}/);
  assert.match(page, /acknowledgedPickupLineIds: selectedPickupItemIds\.filter/);
  assert.match(page, /setError\(copy\.checkAll\)/);
  assert.doesNotMatch(page, /Checks are only a progress aid and never block confirmation/);

  assert.match(action, /acknowledgedPickupLineIds\?: string\[\]/);
  assert.match(action, /missingPickupLineIds/);
  assert.match(action, /Check every pickup item before confirming pickup/);
  assert.doesNotMatch(action, /isChecked: true/);
});

test("viewing one stop focuses the checklist without narrowing pickup scope", () => {
  const routePage = read("src/app/operator/routes/[id]/page.tsx");
  const pickupPage = read("src/app/operator/routes/[id]/pick-list/page.tsx");

  assert.match(routePage, /pick-list\?stop=\$\{stop\.id\}/);
  assert.match(routePage, /t\("View items"\)/);
  assert.match(pickupPage, /const requestedStopId = searchParams\.get\("stop"\)/);
  assert.match(pickupPage, /setSelectedStopIds\(groups\.map\(\(group\) => group\.routeStopId\)\)/);
  assert.match(pickupPage, /setFocusedStopId\(requestedGroup\?\.routeStopId \?\? null\)/);
  assert.match(pickupPage, /const displayedGroups = useMemo/);
  assert.doesNotMatch(pickupPage, /setSelectedStopIds\(requestedGroup \? \[requestedGroup\.routeStopId\]/);
});

test("a confirmed pickup batch for one stop never locks later pending stops", () => {
  const api = read("src/app/api/operator/routes/[id]/pick-list/route.ts");

  assert.match(api, /let hasAnyConfirmedPickup = false/);
  assert.match(api, /hasAnyConfirmedPickup = Boolean\(pickMovementsResult\.data\?\.length\)/);
  assert.match(api, /const confirmed = pendingStopCount === 0 && hasAnyConfirmedPickup/);
  assert.match(api, /pendingStopCount = stops\.filter/);
  assert.doesNotMatch(api, /confirmed = Boolean\(pickMovementsResult\.data\?\.length\)/);
});


test("presentation filtering does not narrow selected pickup scope, acknowledgement or quantities", () => {
  const page = read("src/app/operator/routes/[id]/pick-list/page.tsx");
  const helper = read("src/lib/route-pickup-checklist.ts");
  assert.match(page, /filterPickupItemsForDisplay\(group\.items, pickupSearch, remainingOnly, checkedPickupItemSet\)/);
  assert.match(page, /selectedGroups\.flatMap\(\(group\) => group\.items\.map/);
  assert.match(page, /selectedPickupItemIds\.every\(\(id\) => checkedPickupItemSet\.has\(id\)\)/);
  assert.match(page, /visibleItems\.map\(\(item\) =>/);
  assert.match(page, /acknowledgedPickupLineIds: selectedPickupItemIds\.filter/);
  assert.match(page, /const pickedItems = selectedGroups\.flatMap/);
  assert.match(helper, /remainingOnly && checkedIds\.has\(item\.routeStopItemId\)/);
  assert.doesNotMatch(helper, /\bcheckedIds\.(?:add|delete|clear)\(/);
});
test("route actions and machine list remain visible before history, stock and cash keep separate anchors", () => {
  const page = read("src/app/operator/routes/[id]/page.tsx");
  const position = text => page.indexOf(text);
  assert.ok(position("<OperatorRouteNextActionCard") < position('id="route-machine-stops"'));
  assert.ok(position('id="route-machine-stops"') < position('id="route-activity-record"'));
  assert.ok(position('id="route-pickup-record"') < position('id="route-activity-record"'));
  assert.ok(position('id="route-cash-record"') < position('id="route-activity-record"'));
  assert.match(page, /<RouteCashPanel routeId=\{routeId\}/);
  assert.match(page, /<RouteBagStockFlow routeId=\{routeId\}/);
});
