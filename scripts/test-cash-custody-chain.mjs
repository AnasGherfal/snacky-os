import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { calculateDenominationTotal, combinedCashPosition, getCashCustodyAlerts, missingCashAmount, verifiedCashExpectation, verifiedMissingCashAmount } from "../src/lib/cash-custody.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const migration = read("supabase/migrations/20260906235157_cash_custody_chain.sql");
const simplificationMigration = read("supabase/migrations/20260907144816_simplify_cash_reconciliation.sql");
const ownerSelfHandoffMigration = read("supabase/migrations/20260908120000_owner_admin_self_cash_handoff.sql");
const simpleCountMigration = read("supabase/migrations/20260910001500_simplify_cash_count_to_total_and_period.sql");
const autoPeriodMigration = read("supabase/migrations/20260918211800_cash_period_from_last_removal.sql");
const machineAmountMigration = read("supabase/migrations/20261001090000_cash_removal_machine_amounts_multi_box.sql");
const actions = read("src/lib/cash-actions.ts");
const removalForm = read("src/components/CashRemovalForm.tsx");
const removalPlanner = read("src/components/CashRemovalBoxPlanner.tsx");
const custodyForms = read("src/components/CashCustodyForms.tsx");
const detailPage = read("src/app/cash-collections/[id]/page.tsx");
const editPage = read("src/app/cash-collections/[id]/edit/page.tsx");
const operatorActions = read("src/lib/operator-actions.ts");

function tableDefinition(tableName) {
  const start = migration.indexOf(`create table if not exists public.${tableName}`);
  assert.notEqual(start, -1, `${tableName} table is missing`);
  const end = migration.indexOf(";", start);
  return migration.slice(start, end + 1);
}

test("removal is sealed, evidenced, route-independent, and records machine amounts without posting a counted total", () => {
  assert.match(migration, /record_standalone_cash_removal_impl/);
  assert.match(migration, /route_id,[\s\S]*?values \(\s*null,/i);
  assert.match(migration, /actual_cash_collected,[\s\S]*?null,[\s\S]*?'collected_pending_count'/i);
  assert.match(machineAmountMigration, /record_standalone_cash_removal_group_v1_impl/);
  assert.match(machineAmountMigration, /removed_amount_lyd numeric\(12,2\)/);
  assert.match(removalPlanner, /Amount removed · LYD/);
  assert.match(removalPlanner, /Box {index \+ 1\}/);
  assert.match(removalPlanner, /box_evidence_/);
  assert.match(removalForm, /name="compartments"/);
  assert.doesNotMatch(removalForm, /counted_amount_lyd|name="route_id"/);
  assert.doesNotMatch(machineAmountMigration, /actual_cash_collected\s*=\s*removed_amount_lyd/);
});

test("storage handoff allows an audited owner/admin self-receipt but keeps operators independent", () => {
  assert.match(migration, /receive_cash_into_storage_impl/);
  assert.match(ownerSelfHandoffMigration, /v_is_self_receipt and not v_is_owner_admin/);
  assert.match(ownerSelfHandoffMigration, /array\['owner', 'admin'\]/);
  assert.match(ownerSelfHandoffMigration, /self_received_by_owner_admin/);
  assert.match(ownerSelfHandoffMigration, /all other collectors require an independent receiver/i);
  assert.match(migration, /A storage handoff photo is required/);
  assert.match(ownerSelfHandoffMigration, /custody_status = 'in_storage'/);
  assert.match(actions, /receiveCashIntoStorage/);
  assert.match(custodyForms, /Receive bag into storage/);
  assert.match(detailPage, /!isOwnCollection \|\| isOwnerOrAdmin/);
});

test("operational receipt tables keep declared machine amounts separate from Finance totals", () => {
  const receipt = tableDefinition("cash_removal_receipts");
  const receiptMachines = tableDefinition("cash_removal_receipt_machines");
  assert.doesNotMatch(receipt, /numeric|actual_cash|expected_cash|variance|amount_lyd/);
  assert.doesNotMatch(receiptMachines, /numeric|actual_cash|expected_cash|variance|amount_lyd/);
  assert.match(machineAmountMigration, /alter table public\.cash_removal_receipt_machines[\s\S]*add column if not exists removed_amount_lyd numeric\(12,2\)/);
  assert.doesNotMatch(machineAmountMigration, /add column if not exists actual_cash_collected|add column if not exists expected_cash_lyd|insert into public\.financial_transactions/);
  assert.match(migration, /revoke all on table public\.cash_collections from public, anon, authenticated/);
  assert.match(migration, /create policy "snacky_cash_collection_machines_manager_read"[\s\S]*?owner'[\s\S]*?'finance'[\s\S]*?\);/);
  const machineManagerPolicy = migration.match(/create policy "snacky_cash_collection_machines_manager_read"[\s\S]*?\);/)?.[0] ?? "";
  assert.doesNotMatch(machineManagerPolicy, /warehouse|operator/);
  assert.match(detailPage, /if \(!canSeeMoney\)[\s\S]*?from\("cash_removal_receipts"\)/);
});

test("cash count asks only for one combined total and derives its period automatically", () => {
  assert.equal(calculateDenominationTotal({ "0.5": 2, "5": 3, "20": 4 }, 1.25), 97.25);
  assert.match(simpleCountMigration, /add column if not exists cash_period_start date/);
  assert.match(simpleCountMigration, /add column if not exists cash_period_end date/);
  assert.match(autoPeriodMigration, /previous_full_cash_removal_at/);
  assert.match(autoPeriodMigration, /previous_link\.removal_type = 'full'/);
  assert.match(autoPeriodMigration, /coalesce\(previous_cash\.custody_status, ''\) <> 'voided'/);
  assert.match(autoPeriodMigration, /coalesce\(previous_cash\.review_status, ''\) <> 'voided'/);
  assert.match(autoPeriodMigration, /interval_start_at = snacky_private\.previous_full_cash_removal_at/);
  assert.match(autoPeriodMigration, /v_period_end := \(v_cash\.collected_at at time zone 'Africa\/Tripoli'\)::date/);
  assert.match(autoPeriodMigration, /actual_cash_collected = v_total/);
  assert.match(autoPeriodMigration, /count_witnessed_by = null/);
  assert.match(autoPeriodMigration, /'vms_reconciliation_deferred', true/);
  assert.match(actions, /confirm_cash_count_auto_period_v1/);
  assert.match(actions, /p_total_amount_lyd: totalAmount/);
  assert.doesNotMatch(actions, /formData\.get\("period_start"\)|formData\.get\("period_end"\)/);
  assert.match(custodyForms, /name="total_amount_lyd"/);
  assert.doesNotMatch(custodyForms, /name="period_start"|name="period_end"|Cash period from|Cash period to/);
  assert.match(custodyForms, /The original machine and removal date are preserved/);
  assert.match(custodyForms, /Snacky records your count once; XY comparison can be done later/);
  assert.match(custodyForms, /This saves to the existing removal and records the count date automatically/);
  assert.match(detailPage, /Automatic per machine from previous removal/);
  assert.doesNotMatch(custodyForms, /name="count_witness_id"|denominationFieldName|Count every denomination/);
  assert.doesNotMatch(custodyForms, /formType="cash-total-count"[\s\S]*name="evidence_file"/);
  assert.doesNotMatch(custodyForms, /machine_expected|machine_counted/);
});

test("reconciliation uses exact intervals or one documented manual batch total", () => {
  assert.match(autoPeriodMigration, /calculate_cash_expectation_impl/);
  assert.match(autoPeriodMigration, /v_interval_start := snacky_private\.previous_full_cash_removal_at/);
  assert.doesNotMatch(autoPeriodMigration, /previous_cash\.custody_status in \('reconciled', 'banked'\)/);
  assert.match(autoPeriodMigration, /coalesce\(tx\.payment_time, tx\.delivery_time\) > v_interval_start/);
  assert.match(migration, /duplicate_rank = 1/);
  assert.match(migration, /manual_batch_total_lyd/);
  assert.match(migration, /expected_source = 'manual_override'/);
  assert.match(migration, /abs\(v_variance\) >= 10/);
  assert.match(custodyForms, /never invent machine splits/i);
  assert.equal(missingCashAmount(6_000, 10_000), 4_000);
  assert.equal(missingCashAmount(11_000, 10_000), 0);
  const evidence = { expected_source: "manual_override", expected_calculated_at: "2026-10-25T12:00:00Z" };
  assert.deepEqual(combinedCashPosition([
    { actual_cash_collected: 6_000, vms_expected_cash: 10_000, ...evidence },
    { actual_cash_collected: 2_500, vms_expected_cash: 2_000, ...evidence },
    { actual_cash_collected: null, vms_expected_cash: 1_000, ...evidence },
  ]), {
    actualCash: 8_500,
    expectedCash: 12_000,
    difference: -3_500,
    missingCash: 3_500,
    overageCash: 0,
    batchCount: 2,
  });
});

test("counted cash is available without a bank-transfer stage", () => {
  assert.match(actions, /Cash total saved and added to Snacky LYD/);
  assert.doesNotMatch(actions, /recordCashBankDeposit|voidCashBankDeposit|cash-deposits/);
  assert.doesNotMatch(custodyForms, /CashBankDepositForm|release for banking/);
  assert.doesNotMatch(detailPage, /Bank deposits|Create bank deposit|Banked amount/);
  assert.equal(fs.existsSync(path.join(root, "src/app/cash-deposits/page.tsx")), false);
  assert.equal(fs.existsSync(path.join(root, "src/app/cash-deposits/new/page.tsx")), false);
  assert.match(simplificationMigration, /where custody_status = 'banked'/);
  assert.match(simplificationMigration, /revoke all on function public\.record_cash_bank_deposit[\s\S]*?authenticated, service_role/);
  assert.match(simplificationMigration, /revoke all on function public\.void_cash_bank_deposit[\s\S]*?authenticated, service_role/);
});

test("cash records are immutable and route completion cannot create them", () => {
  assert.match(migration, /cash_collection_events/);
  assert.match(migration, /revoke all on table public\.cash_collection_events from public, anon, authenticated/);
  assert.match(editPage, /Cash custody records are immutable/);
  assert.match(operatorActions, /if \(cashCollected \|\| cashBagId\?\.trim\(\)\) \{\s*throw new Error\(/);
  assert.match(operatorActions, /Do not submit a second cash amount or bag with refill inventory/);
  assert.doesNotMatch(operatorActions, /\.from\("cash_collections"\)/);
  assert.match(migration, /Submission ID was already used for a different custody event/);
});

test("overdue controls stop after reconciliation", () => {
  const now = new Date("2026-09-07T12:00:00.000Z");
  assert.equal(getCashCustodyAlerts({ custody_status: "removed", collected_at: "2026-09-07T08:00:00.000Z" }, now)[0]?.label, "Storage handoff overdue");
  assert.equal(getCashCustodyAlerts({ custody_status: "in_storage", storage_received_at: "2026-09-05T12:00:00.000Z" }, now)[0]?.label, "Cash count overdue");
  assert.equal(getCashCustodyAlerts({ custody_status: "counted", counted_at: "2026-09-05T12:00:00.000Z" }, now).length, 0);
  assert.equal(getCashCustodyAlerts({ custody_status: "reconciled", reconciled_at: "2026-09-04T12:00:00.000Z" }, now).length, 0);
  assert.equal(getCashCustodyAlerts({ custody_status: "banked", reconciled_at: "2026-01-01T00:00:00.000Z" }, now).length, 0);
});

test("unsourced expected cash never becomes a phantom cash shortage", () => {
  const known = { expected_source: "vms_exact", expected_calculated_at: "2026-10-25T12:00:00Z" };
  const unsourced = { actual_cash_collected: 500, vms_expected_cash: 0 };
  assert.equal(verifiedCashExpectation(unsourced), null);
  assert.equal(verifiedMissingCashAmount(unsourced), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, expected_source: "  ", expected_calculated_at: known.expected_calculated_at }), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, expected_calculated_at: "invalid" }), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, vms_expected_cash: "" }), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, vms_expected_cash: null }), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, vms_expected_cash: -1 }), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, vms_expected_cash: "1500.25" }), 1500.25);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, vms_expected_cash: 0 }), 0, "a sourced actual zero remains zero");
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, expected_source: "vms_cash_only_assumption" }), null, "unknown payment methods cannot verify cash-only sales");
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, expected_source: "manual_required" }), null);
  assert.equal(verifiedCashExpectation({ ...unsourced, ...known, expected_source: "future_unreviewed_source" }), null);
  assert.equal(verifiedMissingCashAmount({ ...known, actual_cash_collected: 200, vms_expected_cash: 350 }), 150);
  assert.equal(verifiedMissingCashAmount({ ...known, actual_cash_collected: null, vms_expected_cash: 350 }), null);
  assert.deepEqual(combinedCashPosition([
    unsourced,
    { ...known, actual_cash_collected: 100, vms_expected_cash: 200 },
    { ...known, actual_cash_collected: null, vms_expected_cash: 900 },
  ]), {
    actualCash: 100,
    expectedCash: 200,
    difference: -100,
    missingCash: 100,
    overageCash: 0,
    batchCount: 1,
  });
});
