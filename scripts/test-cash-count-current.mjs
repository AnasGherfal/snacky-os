import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cashCollectionReturnHref, cashHistoryHref, cashMonthRange, currentLibyaCashMonth, shiftCashMonth, cashCountHistoryHref, resolveCashCountMonth } from "../src/lib/cash-current-period.ts";

const file = (path) => readFileSync(path, "utf8");

test("Libya cash month starts at local midnight, not UTC midnight", () => {
  const november = currentLibyaCashMonth(new Date("2026-10-31T22:30:00Z"));
  assert.equal(november.startDate, "2026-11-01");
  assert.equal(november.startTimestamp, "2026-11-01T00:00:00+02:00");
  assert.match(november.label, /November 2026/);
  const october = currentLibyaCashMonth(new Date("2026-10-31T21:59:59Z"));
  assert.equal(october.startDate, "2026-10-01");
});

test("today's cash queue is distinct from immutable older history", () => {
  const root = file("src/app/cash-collections/page.tsx");
  const queue = file("src/app/cash-collections/action-queue/page.tsx");
  const receiving = file("src/components/cash/CashReceiveWorkspace.tsx");
  assert.match(root, /defaultCurrentMonth/);
  assert.match(root, /scopeParam !== "all"/);
  assert.match(root, /effectiveDateFrom/);
  assert.match(root, /Count current cash/);
  assert.match(root, /Older \/ all records/);
  assert.match(queue, /const cutoff=currentLibyaCashMonth\(\)\.startTimestamp/);
  assert.match(receiving, /showHistory/);
  assert.match(receiving, /\/cash-collections\/count/);
});

test("simplified counting reuses the original removal and does not fake count, sales or receipt", () => {
  const page = file("src/app/cash-collections/count/page.tsx");
  const form = file("src/components/CashCustodyForms.tsx");
  assert.match(page, /\.is\("actual_cash_collected", null\)/);
  assert.match(page, /\.in\("custody_status", \["removed", "in_storage"\]\)/);
  assert.match(page, /row\.custody_status === "in_storage"/);
  assert.match(page, /CashCountForm action=\{confirmCashCollectionCount\}/);
  assert.match(page, /Record storage receipt/);
  assert.match(page, /currentLibyaCashMonth\(\)/);
  assert.match(form, /name="total_amount_lyd"/);
  assert.match(form, /Save count to this removal/);
  assert.doesNotMatch(page, /\.insert\(|\.update\(|\.delete\(/);
});

test("photos are private and allow matching removal and stored bag before count", () => {
  const page = file("src/app/cash-collections/count/page.tsx");
  const detail = file("src/app/cash-collections/[id]/page.tsx");
  assert.match(page, /privateStorageObjectUrl\(CASH_EVIDENCE_BUCKET, path\)/);
  assert.match(page, /removal_evidence_path/);
  assert.match(page, /event_type", \["removed", "stored"\]/);
  assert.match(detail, /Photo at machine removal/);
  assert.match(detail, /Photo when placed in storage/);
  assert.match(detail, /id="cash-count"/);
});

test("cash history month ranges handle month-end, leap year and year rollover", () => {
  assert.deepEqual(cashMonthRange("2026-11"), { start: "2026-11-01", end: "2026-11-30" });
  assert.deepEqual(cashMonthRange("2028-02"), { start: "2028-02-01", end: "2028-02-29" });
  assert.equal(cashMonthRange("2026-13"), null);
  assert.equal(shiftCashMonth("2026-01", -1), "2025-12");
  assert.equal(shiftCashMonth("2026-12", 1), "2027-01");
});
test("return from photos preserves list filters and cannot redirect outside the cash list", () => {
  const href = cashHistoryHref({ month: "2026-11", status: "counted", machine_id: "example-machine", page: "2", pageSize: "50", error: "ignore" });
  assert.equal(cashCollectionReturnHref(href, null), href);
  assert.equal(cashCollectionReturnHref("https://evil.example/", "2026-11-30T22:00:00Z"), "/cash-collections?month=2026-12");
  assert.equal(cashCollectionReturnHref(undefined, "2026-11-30T21:59:59Z"), "/cash-collections?month=2026-11");
  assert.equal(cashCollectionReturnHref("/cash-collections?scope=all&next=https%3A%2F%2Fevil.example", null), "/cash-collections?scope=all");
  const page = file("src/app/cash-collections/page.tsx");
  const detail = file("src/app/cash-collections/[id]/page.tsx");
  assert.match(page, /name="month"/);
  assert.match(page, /return_to: cashHistoryHref\(listContext\)/);
  assert.match(page, /Photos & details/);
  assert.match(detail, /cashCollectionReturnHref\(messages.return_to, collectedAt\)/);
});

test("Count cash itself supports previous month review, including already counted photos", () => {
  const now = new Date("2026-12-02T15:39:00Z");
  assert.deepEqual(resolveCashCountMonth(undefined, undefined, now), { current: "2026-12", selected: "2026-12", view: "waiting", range: { start: "2026-12-01", end: "2026-12-31" } });
  assert.equal(resolveCashCountMonth("2026-11", undefined, now).view, "all");
  assert.equal(resolveCashCountMonth("2026-11", "waiting", now).view, "waiting");
  assert.equal(resolveCashCountMonth("2026-11", "counted", now).view, "counted");
  assert.equal(resolveCashCountMonth("2026-13", "invalid", now).selected, "2026-12");
  assert.equal(resolveCashCountMonth("2027-01", undefined, now).selected, "2026-12");
  const href = cashCountHistoryHref({month: "2026-11", view: "all", page: "2", pageSize: "25"});
  assert.equal(cashCollectionReturnHref(href, null), href);
  assert.equal(cashCollectionReturnHref("/cash-collections/count?month=2026-11&view=counted&next=https://evil.example", null), "/cash-collections/count?month=2026-11&view=counted");
  const page = file("src/app/cash-collections/count/page.tsx");
  assert.match(page, /href\(lastMonth, "all"\)/);
  assert.match(page, /name="month"/);
  assert.match(page, /\.gte\("collected_at", start\)\.lt\("collected_at", end\)/);
  assert.match(page, /if \(view === "counted"\) query = query\.not\("actual_cash_collected", "is", null\)/);
  assert.match(page, /awaitingPhysicalCount && row\.custody_status === "in_storage"/);
  assert.match(page, /Actual cash already counted/);
  assert.match(page, /return_to: listHref/);
  assert.match(page, /<Photo path=\{removalPath\}/);
});
