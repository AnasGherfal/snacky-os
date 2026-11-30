import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {tripoliBusinessDate,isBusinessDate,validBusinessDateRange,resolveFinancePeriod,cashDateBounds,recentFinanceRows} from "../src/lib/finance-workspace-period.ts";
import {combinedCashPosition} from "../src/lib/cash-custody.ts";
test("Libya business dates and months do not depend on the server's UTC day",()=>{
 const rollover=new Date("2026-11-30T22:30:00Z");
 assert.equal(tripoliBusinessDate(rollover),"2026-12-01");
 assert.deepEqual(resolveFinancePeriod({},rollover),{period:"this_month",label:"This Month",suffix:"This Month",start:"2026-12-01",end:"2026-12-01",valid:true});
 assert.deepEqual(resolveFinancePeriod({period:"last_month"},rollover),{period:"last_month",label:"Last Month",suffix:"Last Month",start:"2026-11-01",end:"2026-11-30",valid:true});
 assert.equal(resolveFinancePeriod({period:"last_month"},new Date("2024-03-01T00:00:00Z")).end,"2024-02-29");
 assert.equal(resolveFinancePeriod({period:"last_month"},new Date("2027-01-01T00:00:00Z")).start,"2026-12-01");
});
test("invalid and reversed reporting periods do not silently display zero financial totals",()=>{
 assert.equal(isBusinessDate("2026-02-29"),false);
 assert.equal(isBusinessDate("2024-02-29"),true);
 assert.equal(validBusinessDateRange("2026-11-20","2026-11-01"),false);
 assert.equal(resolveFinancePeriod({period:"custom",date_from:"2026-11-20",date_to:"2026-11-01"}).valid,false);
 assert.equal(cashDateBounds("not-a-date","2026-11-30").valid,false);
});
test("cash date end includes the last fraction of the local day",()=>{
 assert.deepEqual(cashDateBounds("2026-11-01","2026-11-30"),{valid:true,from:"2026-11-01T00:00:00+02:00",toExclusive:"2026-12-01T00:00:00+02:00"});
 const bounds=cashDateBounds(undefined,"2026-11-30");
 assert.ok(Date.parse("2026-11-30T21:59:59.999Z")<Date.parse(bounds.toExclusive));
 assert.equal(Date.parse("2026-11-30T22:00:00Z"),Date.parse(bounds.toExclusive));
});
test("recent transactions are ordered by real transaction date and deterministic ties, without mutating ledger input",()=>{
 const rows=[{id:"a",transaction_date:"2026-01-01"},{id:"b",transaction_date:"2026-11-30",created_at:"2026-11-30T07:00:00Z"},{id:"c",transaction_date:"2026-11-30",created_at:"2026-11-30T10:00:00Z"}];
 assert.deepEqual(recentFinanceRows(rows,2).map(row=>row.id),["c","b"]);
 assert.deepEqual(rows.map(row=>row.id),["a","b","c"]);
});
test("verified cash overages are not labeled as zero shortage; unsourced amounts stay excluded",()=>{
 const evidence={expected_source:"vms_exact",expected_calculated_at:"2026-11-30T10:00:00Z"};
 const result=combinedCashPosition([{...evidence,vms_expected_cash:100,actual_cash_collected:120},{...evidence,vms_expected_cash:100,actual_cash_collected:95},{vms_expected_cash:1000,actual_cash_collected:0}]);
 assert.equal(result.difference,15);assert.equal(result.missingCash,0);assert.equal(result.overageCash,15);assert.equal(result.batchCount,2);
});
test("dashboard and cash queue use current custody stages and the same operating month",()=>{
 const dashboard=fs.readFileSync("src/app/dashboard/page.tsx","utf8");
 const cash=fs.readFileSync("src/app/cash-collections/page.tsx","utf8");
 assert.match(dashboard,/\.in\("custody_status", \["removed", "in_storage"\]\)[\s\S]*?\.gte\("collected_at", cashMonth\.startTimestamp\)/);
 assert.match(dashboard,/href: "\/cash-collections\?status=collected_pending_count"/);
 assert.match(cash,/status === "waiting"\) return query\.in\("custody_status", \["removed", "in_storage"\]\)/);
 assert.match(cash,/rawStatus === "collected_pending_count" \? "waiting"/);
 assert.match(cash,/query\.lt\("collected_at", effectiveDateTo\)/);
 assert.match(cash,/combinedPosition\.overageCash > 0/);
 assert.match(cash,/combinedPosition\.difference/);
});
test("finance source errors suppress uncertain totals and settings edits while actual ledger writes are unchanged",()=>{
 const page=fs.readFileSync("src/app/finance/page.tsx","utf8");
 const filtered=fs.readFileSync("src/app/finance/_components/FilteredFinancePage.tsx","utf8");
 assert.match(page,/const latestRows = recentFinanceRows\(rows\)/);
 assert.match(page,/accountReadIncomplete \? "—" : formatFinanceMoney/);
 assert.match(page,/accountReadIncomplete \? <p role="status"/);
 assert.match(filtered,/return <ErrorState title=\{tr\("Finance records unavailable"/);
 assert.match(filtered,/subtotals of the visible page only/);
 assert.ok(filtered.indexOf('query.gte("transaction_date",dateFrom)')<filtered.indexOf("return query.range(from, to)"));
 assert.doesNotMatch(filtered,/\.(?:insert|update|delete|upsert)\(/);
});
