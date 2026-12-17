import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { groupRouteItemsForDisplay, sortPickupProductRows } from "../src/lib/route-pickup-checklist.ts";
const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("route product groups follow the revised physical pickup sequence", () => {
  const products = ["Imported item", "Kinder Bueno", "Water", "Spuds Onion", "Doritos", "Popcorn", "MR Crunch", "X!r Zero", "Pepsi", "Vitrac", "EXO", "MaxFly", "Almarai Banana", "Schweppes", "Bebeto", "GoOn Protein", "Laviva", "Snickers", "Luppo", "Ono cake", "Gardena", "Milka", "Twix wafer roll"].map(productName => ({productName}));
  assert.deepEqual(groupRouteItemsForDisplay(products).map(g=>g.groupKey), ["chips","drinks","chocolates","other"]);
  assert.deepEqual(sortPickupProductRows(products).map(p=>p.productName), ["Doritos","MR Crunch","Spuds Onion","Popcorn","X!r Zero","Pepsi","Vitrac","EXO","MaxFly","Almarai Banana","Schweppes","Water","Twix wafer roll","Laviva","Snickers","Luppo","Ono cake","GoOn Protein","Gardena","Milka","Kinder Bueno","Bebeto","Imported item"]);
});
test("route creation and operator pickup both use the shared sorter", () => {
  assert.match(read("src/app/routes/new/RouteCreateForm.tsx"), /comparePickupProductRows/);
  assert.match(read("src/app/operator/routes/[id]/pick-list/page.tsx"), /comparePickupProductRows/);
});
