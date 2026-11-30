import assert from "node:assert/strict";
import test from "node:test";
import { groupRouteItemsForDisplay, filterPickupItemsForDisplay } from "../src/lib/route-pickup-checklist.ts";

test("route product grouping maps the expected snack families", () => {
  const grouped = groupRouteItemsForDisplay([
    { productName: "Luppo" },
    { productName: "Galaxy" },
    { productName: "Snickers" },
    { productName: "Twix" },
    { productName: "X!R / Exar" },
    { productName: "Almarai chocolate" },
    { productName: "Almarai strawberry" },
    { productName: "Bebeto" },
    { productName: "Mr Crunch" },
    { productName: "Doritos" },
    { productName: "water" },
  ]);

  const groupByProduct = new Map(
    grouped.flatMap((group) => group.items.map((item) => [item.productName.toLowerCase(), group.groupKey])),
  );

  assert.equal(groupByProduct.get("luppo"), "chocolates");
  assert.equal(groupByProduct.get("galaxy"), "chocolates");
  assert.equal(groupByProduct.get("snickers"), "chocolates");
  assert.equal(groupByProduct.get("twix"), "chocolates");
  assert.equal(groupByProduct.get("x!r / exar"), "drinks");
  assert.equal(groupByProduct.get("almarai chocolate"), "almarai_dairy");
  assert.equal(groupByProduct.get("almarai strawberry"), "almarai_dairy");
  assert.equal(groupByProduct.get("bebeto"), "candy");
  assert.equal(groupByProduct.get("mr crunch"), "chips");
  assert.equal(groupByProduct.get("doritos"), "chips");
  assert.equal(groupByProduct.get("water"), "water");
});


test("pickup filters handle Arabic, SKU and unchecked lines without mutating the selected inventory", () => {
  const items = [
    { routeStopItemId:"a", productName:"Doritos Red", sku:"A-01", confirmedQty:8 },
    { routeStopItemId:"b", productName:"دُوريتوس أحمر", sku:"A-02", confirmedQty:12 },
    { routeStopItemId:"c", productName:"Water", sku:"W-01", productCategory:"Drinks", confirmedQty:6 },
  ];
  const checked = new Set(["a"]);
  assert.deepEqual(filterPickupItemsForDisplay(items,"doritos a-01",false,checked).map(i=>i.routeStopItemId),["a"]);
  assert.deepEqual(filterPickupItemsForDisplay(items,"دوريتوس",true,checked).map(i=>i.routeStopItemId),["b"]);
  assert.deepEqual(filterPickupItemsForDisplay(items,"drinks",false,checked).map(i=>i.routeStopItemId),["c"]);
  assert.deepEqual(filterPickupItemsForDisplay(items,"",true,checked).map(i=>i.routeStopItemId),["b","c"]);
  assert.deepEqual(filterPickupItemsForDisplay(items,"missing",false,checked),[]);
  assert.deepEqual(items.map(i=>i.confirmedQty),[8,12,6]);
  assert.deepEqual([...checked],["a"]);
});
