import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBanknoteTopup, readBanknoteTopup, sameBanknoteTopup, declaredSameBagCents, cashChangeNotesComparison } from "../src/lib/banknote-topup.ts";
test("only explicit whole 1-LYD notes from zero to thirty, with a valid source",()=>{
  assert.deepEqual(parseBanknoteTopup({amount:0,source:"none"}),{amount:0,source:"none"});
  assert.deepEqual(parseBanknoteTopup({amount:30,source:"collected_cash"}),{amount:30,source:"collected_cash"});
  assert.deepEqual(parseBanknoteTopup({amount:17,source:"other_funds"}),{amount:17,source:"other_funds"});
  for(const v of [null,undefined,{}, {amount:"10",source:"collected_cash"},{amount:31,source:"collected_cash"},{amount:-1,source:"other_funds"},{amount:1.5,source:"other_funds"},{amount:0,source:"collected_cash"},{amount:10,source:"none"},{amount:10,source:"unknown"}])assert.equal(parseBanknoteTopup(v),null);
  assert.equal(readBanknoteTopup(null),null);
  assert.deepEqual(readBanknoteTopup({notes_added:0,source:"none"}),{amount:0,source:"none"});
  assert.equal(sameBanknoteTopup({amount:10,source:"collected_cash"},{amount:10,source:"other_funds"}),false);
});
test("only a recorded same-bag allocation can contribute to a provisional adjustment",()=>{
  assert.equal(declaredSameBagCents({amount:20,source:"collected_cash"},"bag-a","bag-a"),2000);
  assert.equal(declaredSameBagCents({amount:20,source:"collected_cash"},"bag-b","bag-a"),0);
  assert.equal(declaredSameBagCents({amount:20,source:"collected_cash"},null,"bag-a"),0);
  assert.equal(declaredSameBagCents({amount:20,source:"other_funds"},"bag-a","bag-a"),0);
  assert.equal(declaredSameBagCents(null,null,"bag-a"),0);
});
test("route completion and report keep declarations separate from cash transactions",()=>{
  const read=p=>readFileSync(p,"utf8");
  const page=read("src/app/operator/routes/[id]/stops/[stopId]/page.tsx");
  const api=read("src/app/api/operator/routes/[id]/stops/[stopId]/route.ts");
  const actions=read("src/lib/operator-actions.ts");
  const report=read("src/app/cash-collections/report/page.tsx");
  assert.match(page,/stopReadiness\.canComplete && Boolean\(banknoteTopup\)/);
  assert.match(page,/banknoteTopup,\s*manualReview: selfReviewChecks,\s*notes,/);
  assert.match(page,/No photo needed/);
  assert.match(api,/parseBanknoteTopup\(payload\.banknoteTopup\)/);
  const completion=actions.slice(actions.indexOf("export async function completeStop("));
  const access=completion.indexOf("canAccessOperatorRoute(routeAccessProfile, route.operator_id)");
  const save=completion.indexOf("await saveRouteStopBanknoteTopup(");
  const inventory=completion.indexOf('"snacky_commit_route_stop_inventory_v1"');
  const required=completion.indexOf('code: "BANKNOTE_TOPUP_REQUIRED"');
  assert.ok(access>=0 && required>access && save>required && inventory>save);
  assert.match(completion,/const finalBanknotes = savedBanknotes \?\? suppliedBanknotes;\s*(?:\/\/[^\n]*\n\s*)*if \(!finalBanknotes && stop\.status !== ROUTE_STOP_COMPLETED_STATUS\) \{[\s\S]*?return actionFailure\([\s\S]*?code: "BANKNOTE_TOPUP_REQUIRED"/);
  assert.match(api,/if \(code === "BANKNOTE_TOPUP_REQUIRED" \|\| code === "OPERATOR_SELF_REVIEW_REQUIRED" \|\| code === "PHYSICAL_REFILL_CONFIRMATION_REQUIRED"\) return 428;/);
  assert.match(page,/responseCode\(parsed\.payload\) === "BANKNOTE_TOPUP_REQUIRED"/);
  assert.match(read("src/lib/banknote-topup-server.ts"),/db\.rpc\("record_route_stop_banknote_topup_v1"/);
  assert.doesNotMatch(completion,/\bp_stop_id\s*:/);
  assert.match(completion,/sameBanknoteTopup\(savedBanknotes,suppliedBanknotes\)/);
  assert.match(report,/Not recorded/);assert.match(report,/declaredSameBagCents/);assert.match(report,/Raw net difference/);
  const sql=read("supabase/migrations/20261202193905_route_stop_banknote_topup_v1.sql");
  assert.match(sql,/notes_added between 0 and 30/);
  assert.match(sql,/enable row level security/);
  assert.match(sql,/revoke all on public\.route_stop_banknote_topups from public, anon, authenticated/);
  assert.match(sql,/where cr\.route_stop_id=p_stop_id/);
  assert.match(sql,/return to_jsonb\(v\)/);
  assert.doesNotMatch(sql,/insert into public\.financial_transactions|update public\.cash_collections/);
});


test("counted cash and XY remain independent; only linked same-bag notes explain the difference",()=>{
 const notes={declaredAmount:30,sameBagAmount:20,otherFundsAmount:5,unlinkedAmount:5,recordedStops:3,missingStops:0};
 assert.deepEqual(cashChangeNotesComparison(480,500,notes),{rawCents:-2000,adjustmentCents:2000,adjustedCents:0});
 assert.deepEqual(cashChangeNotesComparison(480,500,{...notes,sameBagAmount:0}),{rawCents:-2000,adjustmentCents:0,adjustedCents:-2000});
 assert.deepEqual(cashChangeNotesComparison(480,500,undefined),{rawCents:-2000,adjustmentCents:0,adjustedCents:-2000});
 assert.equal(cashChangeNotesComparison(null,500,notes),null);
 assert.equal(cashChangeNotesComparison(480,null,notes),null);
 assert.deepEqual(cashChangeNotesComparison(480.05,500.10,notes),{rawCents:-2005,adjustmentCents:2000,adjustedCents:-5});
});
test("cash count and comparison use receipt-scoped note declarations, not ledger adjustments",()=>{
 const loader=readFileSync("src/lib/banknote-topup-report.ts","utf8");
 const api=readFileSync("src/app/api/cash-handling/route.ts","utf8");
 const receive=readFileSync("src/components/cash/CashReceiveWorkspace.tsx","utf8");
 const count=readFileSync("src/app/cash-collections/count/page.tsx","utf8");
 const compare=readFileSync("src/app/cash-collections/compare/page.tsx","utf8");
 assert.ok(loader.includes('r.collection_id===receipt.collectionId'));
 assert.ok(loader.includes('r.machine_id===receipt.machineId'));
 assert.ok(loader.includes('summary.missingStops++'));
 assert.ok(api.includes('loadCashChangeNotes(view.rows.map(row=>row.id))'));
 assert.ok(api.indexOf('const view = data as CashWorkspace')<api.indexOf('loadCashChangeNotes(view.rows.map'));
 assert.ok(receive.includes('notes={box.changeNotes}'));
 assert.ok(count.includes('loadCashChangeNotes(ids)'));
 assert.ok(compare.includes('status && !savedForDifferentPeriod ? status.vms_cash_lyd : null'));
 assert.ok(receive.includes('payload={amount:amount.trim(),cash_location:cashLocation.trim()}'));
});
