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
  assert.equal(groupByProduct.get("almarai chocolate"), "drinks");
  assert.equal(groupByProduct.get("almarai strawberry"), "drinks");
  assert.equal(groupByProduct.get("bebeto"), "chocolates");
  assert.equal(groupByProduct.get("mr crunch"), "chips");
  assert.equal(groupByProduct.get("doritos"), "chips");
  assert.equal(groupByProduct.get("water"), "drinks");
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

test("name-first grouping ignores misleading categories and keeps the requested families together", () => {
  const input = [
    { productName: "Bebeto Watermelon gummy candy", productCategory: "drink" },
    { productName: "Almarai Chocolate", productCategory: "chocolate" },
    { productName: "GoOn Energy", productCategory: "snack" },
    { productName: "Spuds Cheese twist 25g", productCategory: "drink" },
    { productName: "PopCorn Chocolate", productCategory: "snack" },
    { productName: "MR Crunch", productCategory: "drink" },
    { productName: "Doritos green hot" },
    { productName: "X!r zero" },
    { productName: "EXO", productCategory: "needs_review" },
    { productName: "MaxFly" },
    { productName: "Water" },
    { productName: "Twix wafer roll" },
    { productName: "Laviva" },
    { productName: "Kinder Bueno", productCategory: "drink" },
  ];
  const groups = groupRouteItemsForDisplay(input);
  assert.deepEqual(groups.map(g => g.groupKey), ["chips", "drinks", "chocolates"]);
  assert.deepEqual(groups[0].items.map(x => x.productName), ["Doritos green hot", "MR Crunch", "Spuds Cheese twist 25g", "PopCorn Chocolate"]);
  assert.deepEqual(groups[1].items.map(x => x.productName), ["X!r zero", "EXO", "MaxFly", "Almarai Chocolate", "Water"]);
  assert.deepEqual(groups[2].items.map(x => x.productName), ["Twix wafer roll", "Laviva", "GoOn Energy", "Kinder Bueno", "Bebeto Watermelon gummy candy"]);
});
