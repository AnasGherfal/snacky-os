import { isUnnumberedCashReference } from "./cash-handover.ts";

export const CASH_DENOMINATIONS = [0.25, 0.5, 1, 5, 10, 20, 50] as const;

export type CashDenomination = (typeof CASH_DENOMINATIONS)[number];
export type CashCustodyStatus = "removed" | "in_storage" | "counted" | "reconciled" | "banked" | "voided";
export type CashAlertSeverity = "warning" | "critical";

export type CashCustodyAlert = {
  severity: CashAlertSeverity;
  label: string;
  detail: string;
};

export type CashCustodyAlertInput = {
  custody_status?: string | null;
  reconciliation_status?: string | null;
  collected_at?: string | null;
  storage_received_at?: string | null;
  counted_at?: string | null;
  reconciled_at?: string | null;
  storage_seal_condition?: string | null;
  count_seal_condition?: string | null;
  cash_bag_id?: string | null;
  vms_expected_cash?: number | string | null;
  expected_source?: string | null;
  expected_calculated_at?: string | null;
};

export function denominationKey(denomination: CashDenomination) {
  return String(denomination);
}

export function denominationFieldName(denomination: CashDenomination) {
  return `denomination_${denominationKey(denomination).replace(".", "_")}`;
}

export function calculateDenominationTotal(counts: Record<string, number>, otherAmount = 0) {
  const counted = CASH_DENOMINATIONS.reduce((total, denomination) => {
    const quantity = Math.max(0, Math.trunc(Number(counts[denominationKey(denomination)] ?? 0)));
    return total + denomination * quantity;
  }, 0);
  return Math.round((counted + Math.max(0, Number(otherAmount) || 0)) * 100) / 100;
}

export function missingCashAmount(actualCash: number | null | undefined, expectedCash: number | null | undefined) {
  if (actualCash === null || actualCash === undefined || expectedCash === null || expectedCash === undefined) return null;
  return Math.round(Math.max(Number(expectedCash) - Number(actualCash), 0) * 100) / 100;
}

export type CashExpectationEvidence = {
  vms_expected_cash?: number | string | null;
  expected_source?: string | null;
  expected_calculated_at?: string | null;
};

/**
 * A numeric expected amount alone does not establish an XY/VMS comparison.
 * A dated source must be exact VMS or a documented manual total.
 * In particular, historical zero amounts and VMS cash-only assumptions are not verified.
 * Do not backfill or alter these financial records implicitly.
 */
export function verifiedCashExpectation(row: CashExpectationEvidence): number | null {
  const source = typeof row.expected_source === "string" ? row.expected_source.trim() : "";
  const timestamp = typeof row.expected_calculated_at === "string" ? row.expected_calculated_at.trim() : "";
  // A cash-only payment-method assumption is not a verified comparison.
  // These are the documented sources set by the active reconciliation RPC.
  if (!(["vms_exact", "manual_override"] as string[]).includes(source)
      || !timestamp || !Number.isFinite(Date.parse(timestamp))) return null;
  const raw = row.vms_expected_cash;
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) return null;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

export function verifiedMissingCashAmount(row: CashExpectationEvidence & {
  actual_cash_collected?: number | string | null;
}): number | null {
  const expected = verifiedCashExpectation(row);
  const raw = row.actual_cash_collected;
  if (expected === null || raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) return null;
  const actual = Number(raw);
  return Number.isFinite(actual) && actual >= 0 ? missingCashAmount(actual, expected) : null;
}

export function combinedCashPosition(rows: Array<CashExpectationEvidence & {
  actual_cash_collected?: number | string | null;
}>) {
  let actualCash = 0;
  let expectedCash = 0;
  let batchCount = 0;

  for (const row of rows) {
    const expected = verifiedCashExpectation(row);
    const raw = row.actual_cash_collected;
    if (expected === null || raw === null || raw === undefined
      || (typeof raw === "string" && raw.trim() === "")) continue;
    const actual = Number(raw);
    if (!Number.isFinite(actual) || actual < 0) continue;
    actualCash += actual;
    expectedCash += expected;
    batchCount += 1;
  }

  actualCash = Math.round(actualCash * 100) / 100;
  expectedCash = Math.round(expectedCash * 100) / 100;
  const difference = Math.round((actualCash - expectedCash) * 100) / 100;
  return {
    actualCash,
    expectedCash,
    difference,
    missingCash: Math.max(-difference, 0),
    overageCash: Math.max(difference, 0),
    batchCount,
  };
}

export function cashCustodyStatusLabel(status: string | null | undefined) {
  const labels: Record<string, string> = {
    removed: "Waiting to be counted — handoff due",
    in_storage: "Waiting to be counted",
    counted: "Counted — VMS check pending",
    reconciled: "Counted & reconciled",
    banked: "Counted & reconciled",
    voided: "Voided",
  };
  return labels[String(status ?? "")] ?? "Unknown";
}

function hoursSince(value: string | null | undefined, now: Date) {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, (now.getTime() - timestamp) / 3_600_000);
}

function ageLabel(hours: number) {
  if (hours < 24) return `${Math.floor(hours)}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = Math.floor(hours % 24);
  return remainingHours ? `${days}d ${remainingHours}h` : `${days}d`;
}

export function getCashCustodyAlerts(row: CashCustodyAlertInput, now = new Date()): CashCustodyAlert[] {
  const alerts: CashCustodyAlert[] = [];
  const status = row.custody_status;

  if (row.reconciliation_status === "variance_review") {
    // Unnumbered cash bags are deliberately labeled "mismatch" by the handover
    // workflow because no physical printed number exists. That is a source/
    // identity evidence gap, NOT proof of a broken seal or missing cash.
    const unnumberedReferenceOnly =
      status === "counted"
      && isUnnumberedCashReference(row.cash_bag_id)
      && row.storage_seal_condition !== "broken"
      && row.count_seal_condition !== "broken"
      && verifiedCashExpectation(row) === null;
    const physicalSealException =
      [row.storage_seal_condition, row.count_seal_condition].some((condition) =>
        condition && condition !== "intact"
        && (!isUnnumberedCashReference(row.cash_bag_id) || condition === "broken"));
    const unsourcedLegacyReview = status === "counted"
      && verifiedCashExpectation(row) === null
      && !physicalSealException
      && !unnumberedReferenceOnly;
    alerts.push(unnumberedReferenceOnly
      ? { severity: "warning", label: "Cash counted — unnumbered bag needs evidence review",
          detail: "The physical count is saved. The electronic bag reference is not a printed seal. This flag alone is not a cash shortage; cash-only XY comparison remains separate." }
      : unsourcedLegacyReview
      ? { severity: "warning", label: "Cash counted — VMS/source not verified",
          detail: "This old variance-review label has no dated verified expected-cash source. The recorded count is preserved. No missing-cash amount can be concluded from this flag." }
      : { severity: "critical", label: "Owner review required", detail: "The combined batch total or physical seal evidence has an unresolved verified or material exception." });
  }
  if ([row.storage_seal_condition, row.count_seal_condition].some((condition) => condition && condition !== "intact")) {
    if (isUnnumberedCashReference(row.cash_bag_id)
        && ![row.storage_seal_condition,row.count_seal_condition].some(c => c === "broken")) {
      alerts.push({ severity: "warning", label: "Unnumbered cash bag — physical reference not verified",
        detail: "This bag has no printed seal reference. Match the machine, pickup time and photos. This does NOT mean a broken or mismatched physical seal was observed." });
    } else {
      alerts.push({ severity: "critical", label: "Seal exception", detail: "A broken or mismatched seal must be resolved by an owner or admin." });
    }
  }

  const threshold = status === "removed"
    ? { date: row.collected_at, hours: 2, label: "Storage handoff overdue" }
    : status === "in_storage"
      ? { date: row.storage_received_at, hours: 24, label: "Cash count overdue" }
      : null;

  if (threshold) {
    const age = hoursSince(threshold.date, now);
    if (age !== null && age >= threshold.hours) {
      const unlinkedHistoricalRemoval = status === "removed"
        && age >= 24 * 30 && !row.cash_bag_id;
      alerts.push(unlinkedHistoricalRemoval
        ? {
            severity: "warning", label: "Historical removal — final count not linked",
            detail: "This old ledger row has no printed bag reference or recorded count. It may overlap other counted history; do not treat it as current physical cash or add money to Finance without matching evidence.",
          }
        : {
            severity: status === "removed" ? "critical" : "warning",
            label: threshold.label,
            detail: `This stage has been open for ${ageLabel(age)}; target is ${threshold.hours} hours.`,
          });
    }
  }

  return alerts;
}

/** Read-only queue controls. Reuse the established custody targets and seal
 * evidence rules; never infer a physical shortage from an overdue stage. */
export function cashQueueControls(row: CashCustodyAlertInput, now = new Date()) {
  const alerts = getCashCustodyAlerts(row, now);
  const removalHours = hoursSince(row.collected_at, now);
  const stageHours = row.custody_status === "removed" ? removalHours
    : row.custody_status === "in_storage" ? hoursSince(row.storage_received_at, now)
    : null;
  const handoffOverdue = alerts.some(alert => alert.label === "Storage handoff overdue");
  const countOverdue = alerts.some(alert => alert.label === "Cash count overdue");
  const openThreeDays = removalHours !== null && removalHours >= 72;
  const priority = alerts.some(alert => alert.severity === "critical") ? 3
    : countOverdue ? 2 : openThreeDays ? 1 : 0;
  return {
    alerts, handoffOverdue, countOverdue, openThreeDays, priority,
    removalAge: removalHours === null ? null : ageLabel(removalHours),
    stageAge: stageHours === null ? null : ageLabel(stageHours),
  };
}

export function prioritizeCashQueueRows<T extends {id:string;collected_at?:string|null;control:ReturnType<typeof cashQueueControls>}>(rows: readonly T[]): T[] {
  const timestamp = (value: string|null|undefined) => {
    const parsed = Date.parse(value ?? "");
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  };
  return [...rows].sort((a,b) => b.control.priority - a.control.priority
    || timestamp(a.collected_at) - timestamp(b.collected_at)
    || a.id.localeCompare(b.id));
}
