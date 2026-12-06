import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {isRouteScopeId} from "../src/lib/route-scope-id.ts";

test("rescheduled HTMall stop retains its persisted ID and is accepted by route scope validation",()=>{
 assert.equal(isRouteScopeId("10f23e8f-9122-fe58-91b4-43dbbfb34040"),true);
 assert.equal(isRouteScopeId("33dfbbc6-69cc-49a4-b747-b24a7af3773a"),true);
 assert.equal(isRouteScopeId("019bb4f0-1234-7123-8123-123456789abc"),true);
 for(const value of [null,undefined,{},42,"","undefined","../route","00000000-0000-0000-0000-000000000000","10f23e8f-9122-fe58-91b4-43dbbfb34040/"," 10f23e8f-9122-fe58-91b4-43dbbfb34040"]) assert.equal(isRouteScopeId(value),false);
});
test("all affected machine visit endpoints use consistent route scope checks",()=>{
 const base="src/app/api/operator/routes/[id]/stops/[stopId]/";
 for(const suffix of ["route.ts","xy-slot-product/route.ts","xy-slot-swap/route.ts","xy-final-quantities/route.ts","quantity-confirmation/route.ts","smart-return/route.ts","adjustments/route.ts","completion-photo/route.ts","cash/route.ts"]){
  const src=fs.readFileSync(new URL("../"+base+suffix,import.meta.url),"utf8");
  assert.match(src,/!isRouteScopeId\(routeId\) \|\| !isRouteScopeId\(stopId\)/,suffix);
  if(suffix==="adjustments/route.ts") {
   assert.match(src,/getAuthAccessToken\(\)/);
   assert.match(src,/supabase\.rpc\("create_route_inventory_adjustment"/);
  } else assert.match(src,/canAccessOperatorRoute/,suffix);
 }
});
