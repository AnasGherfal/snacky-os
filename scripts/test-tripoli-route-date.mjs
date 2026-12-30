import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {stripTypeScriptTypes} from "node:module";
const source=fs.readFileSync(new URL("../src/lib/tripoli-route-date.ts",import.meta.url),"utf8");
const {tripoliRouteDate}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(source)).toString("base64"));
test("Tripoli midnight precedes UTC midnight by two hours",()=>{
 assert.equal(tripoliRouteDate(new Date("2026-12-29T21:59:59Z")),"2026-12-29");
 assert.equal(tripoliRouteDate(new Date("2026-12-29T22:00:00Z")),"2026-12-30");
 assert.equal(tripoliRouteDate(new Date("2026-12-29T22:41:00Z")),"2026-12-30");
 assert.equal(tripoliRouteDate(new Date("2026-12-29T22:41:00Z"),1),"2026-12-31");
});
test("next Tripoli service date rolls into next year",()=>{
 assert.equal(tripoliRouteDate(new Date("2026-12-30T22:01:00Z"),1),"2027-01-01");
});
