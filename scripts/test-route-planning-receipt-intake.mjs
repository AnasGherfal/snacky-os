import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {filterRouteMachineChoices} from "../src/lib/route-machine-choice-filter.ts";
import {supplierPaymentToday,supplierPaymentDate} from "../src/lib/supplier-payment-state.ts";
const machines=[{id:"a",name:"HTMall",machine_code:"2509000371",location_name:"Tripoli"},{id:"b",name:"جامعةُ التحدي",machine_code:"2509000370",location_name:"الأندلس"},{id:"c",name:"Khalij",machine_code:"2510001719"}];
test("route selection view searches actual machine names, sites and codes without altering the selection",()=>{
 const ids=["c","a"];
 assert.deepEqual(filterRouteMachineChoices(machines,"htmall 0371",false,ids).map(m=>m.id),["a"]);
 assert.deepEqual(filterRouteMachineChoices(machines,"جامعة التحدي الاندلس",false,ids).map(m=>m.id),["b"]);
 assert.deepEqual(filterRouteMachineChoices(machines,"",true,ids).map(m=>m.id),["a","c"]);
 assert.deepEqual(filterRouteMachineChoices(machines,"unknown",true,ids),[]);
 assert.deepEqual(ids,["c","a"]);
 assert.deepEqual(machines.map(m=>m.id),["a","b","c"]);
});
test("purchase date uses Libya's day and rejects impossible scanned dates",()=>{
 assert.equal(supplierPaymentToday(new Date("2026-11-30T22:30:00Z")),"2026-12-01");
 assert.equal(supplierPaymentDate("2026-02-29"),null);
 assert.equal(supplierPaymentDate("2024-02-29"),"2024-02-29T12:00:00+02:00");
});
test("route filters only change rendered choices; the actual creation payload is unchanged",()=>{
 const source=fs.readFileSync("src/app/routes/new/RouteCreateForm.tsx","utf8");
 assert.match(source,/filterRouteMachineChoices\(machines,machineChoiceSearch,selectedMachinesOnly,machineIds\)/);
 assert.match(source,/visibleMachineChoices\.map\(/);
 assert.match(source,/manualStopItems: creationMode === "full" \? manualStopItems : \[\]/);
 assert.match(source,/const issues = validateStock\(\)/);
 assert.match(source,/toggleRouteMachine\(machine\.id\)/);
 assert.match(source,/disabled=\{saving \|\| smartPlanning \|\| uncertainRouteSave\}/);
});
test("receipt scan results are tied to the current attempt and cannot be applied twice in the active form",()=>{
 const scan=fs.readFileSync("src/components/NewPurchaseWithReceiptScan.tsx","utf8");
 const form=fs.readFileSync("src/components/PurchaseForm.tsx","utf8");
 assert.ok(scan.indexOf("<PurchaseReceiptPicker")<scan.indexOf("<PurchaseForm"));
 assert.match(scan,/if\(scanInFlight\.current\|\|scanApplied\.current\)return/);
 assert.match(scan,/const revision=\+\+scanRevision\.current/);
 assert.match(scan,/if\(revision!==scanRevision\.current\)return;\s*setPendingScan\(draft\)/);
 assert.match(scan,/scanRevision\.current\+\+;\s*setPendingScan\(null\)/);
 assert.match(scan,/canApplyScan\(pendingScan\) && !appliedScan && !isScanning/);
 assert.match(scan,/scanApplied\.current=true;\s*setAppliedScan\(pendingScan\)/);
 assert.match(form,/purchaseDateExplicitlySet\.current=Boolean\(draft\.details\?\.purchaseDate\)/);
 assert.match(form,/!purchaseDateExplicitlySet\.current && receiptScan\.receiptDate && supplierPaymentDate\(receiptScan\.receiptDate\)/);
 assert.match(form,/return \[\.\.\.current, \.\.\.extractedLines\]/);
});
