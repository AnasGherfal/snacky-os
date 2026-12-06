/**
 * Snacky six-shelf XY cabinets: top shelf 0, bottom shelf 5.
 *
 * All route stops share the same physical row labels, irrespective of machine
 * location, identifier, sparse channels or the particular product layout.
 * XY slot codes are actual editable vendor selections, not physical row
 * numbers. Never generate nonexistent XY slots to fill a visible row.
 */
export const SNACKY_PHYSICAL_ROW_COUNT = 6;

export type MachineLayoutGroupOptions = {
  // Kept for existing route calls; grouping must not be tied to one machine.
  machineCode?: string | null;
};

function laneNumber(value: string): number | null {
  const code = String(value ?? "").trim();
  // Historical VMS-## product identifiers do not address a physical XY lane.
  if (!/^\d{1,3}$/.test(code)) return null;
  const lane = Number(code);
  return Number.isSafeInteger(lane) && lane >= 1 && lane <= 60 ? lane : null;
}

export function physicalMachineRowForSlot(
  slotCode: string,
  _options: MachineLayoutGroupOptions = {},
): number | null {
  const lane = laneNumber(slotCode);
  return lane === null ? null : Math.floor((lane - 1) / 10);
}

export function unmappedMachineSelectionCodes<T extends { slotCode: string }>(
  slots: readonly T[],
  options: MachineLayoutGroupOptions = {},
): string[] {
  return slots
    .filter((slot) => physicalMachineRowForSlot(slot.slotCode, options) === null)
    .map((slot) => slot.slotCode);
}

/**
 * Certain six-shelf cabinets have only five final water lanes (046-050)
 * without any 041-045 or 051-060 lanes. The owner-provided example places
 * these on the lowest shelf. Detect this from the lane pattern itself, never
 * from one hardcoded machine ID. This does not create a 041-045 stock lane.
 */
function hasSparseLastShelf<T extends { slotCode: string }>(slots: readonly T[]): boolean {
  const lanes = slots.map((slot) => laneNumber(slot.slotCode)).filter((n): n is number => n !== null);
  return lanes.some((n) => n >= 46 && n <= 50)
    && !lanes.some((n) => n >= 41 && n <= 45)
    && !lanes.some((n) => n >= 51 && n <= 60);
}

export function groupMachineLayoutRows<T extends { slotCode: string }>(
  slots: readonly T[],
  _options: MachineLayoutGroupOptions = {},
): Array<{ rowIndex: number; slots: T[] }> {
  // A failed/unavailable XY read is not proof of a physical layout. Leave the
  // existing "No XY machine layout" state intact until at least one real
  // selection was fetched; never invent six editable-looking empty shelves.
  if (slots.length === 0) return [];
  const rows = new Map<number, T[]>();
  const sparseLastShelf = hasSparseLastShelf(slots);

  for (const slot of slots) {
    const lane = laneNumber(slot.slotCode);
    if (lane === null) continue;
    const usualRow = Math.floor((lane - 1) / 10);
    const row = sparseLastShelf && lane >= 46 && lane <= 50 ? 5 : usualRow;
    rows.set(row, [...(rows.get(row) ?? []), slot]);
  }

  // Always show six physical shelves 0–5 for every Snacky machine.
  // A shelf without a mapped XY lane is read-only, not a fictitious slot.
  return Array.from({ length: SNACKY_PHYSICAL_ROW_COUNT }, (_, rowIndex) => ({
    rowIndex,
    slots: (rows.get(rowIndex) ?? []).sort((a, b) =>
      Number(a.slotCode) - Number(b.slotCode)),
  }));
}

/**
 * Visibility is separate from editability. A vendor-reported unassigned lane,
 * historical shipment or omitted configured selection is shown at its own
 * shelf, but is not an inventory row. Numeric gaps are diagnostic only.
 */
export type SelectionReview = {
  slotCode: string;
  state: "unassigned" | "missing_from_read" | "hidden_configured_conflict";
  currentQty: number | null;
  capacity: number | null;
  previouslyConfigured: boolean;
  lastShipmentDate: string | null;
};

export function selectionDisplayCode(value: string): string {
  const code = String(value ?? "").trim();
  return /^\d{1,4}$/.test(code) && Number(code) > 0
    ? String(Number(code)).padStart(3, "0") : code;
}

export function machineSelectionVisibility<T extends { slotCode: string }>(
  rows: readonly { rowIndex: number; slots: readonly T[] }[],
  reviews: readonly SelectionReview[],
  hiddenCodes: readonly string[] = [],
) {
  const hidden = new Set(hiddenCodes.map(selectionDisplayCode));
  const assigned = rows.flatMap(row => row.slots.map(slot => ({ slotCode: selectionDisplayCode(slot.slotCode) })));
  const assignedCodes = new Set(assigned.map(slot => slot.slotCode));
  // Use the existing sparse-bottom-shelf rule from the configured rows.
  const sparse = hasSparseLastShelf(assigned);
  const reviewByCode = new Map<string, SelectionReview>();
  for (const review of reviews) {
    const code = selectionDisplayCode(review.slotCode);
    if (hidden.has(code) && review.state !== "hidden_configured_conflict") continue;
    if (!reviewByCode.has(code)) reviewByCode.set(code, { ...review, slotCode: code });
  }
  const physicalRow = (code: string) => {
    const lane = laneNumber(code);
    if (lane === null) return null;
    return sparse && lane >= 46 && lane <= 50 ? 5 : Math.floor((lane - 1) / 10);
  };
  const visibleRows = rows.length ? rows : reviews.some(review => physicalRow(review.slotCode) !== null)
    ? Array.from({ length: SNACKY_PHYSICAL_ROW_COUNT }, (_, rowIndex) => ({ rowIndex, slots: [] as T[] }))
    : [];
  return visibleRows.map(row => {
    const rowReviews = [...reviewByCode.values()].filter(review =>
      physicalRow(review.slotCode) === row.rowIndex && !assignedCodes.has(review.slotCode));
    const evidenceCodes = new Set([...row.slots.map(slot => selectionDisplayCode(slot.slotCode)), ...rowReviews.map(review => review.slotCode)]);
    const configuredNumbers = row.slots.map(slot => laneNumber(selectionDisplayCode(slot.slotCode))).filter((n): n is number => n !== null);
    // A gap is not evidence that a physical coil exists; show it as text only.
    const unreportedCodes: string[] = [];
    if (configuredNumbers.length > 1) {
      for (let n = Math.min(...configuredNumbers); n <= Math.max(...configuredNumbers); n++) {
        const code = String(n).padStart(3, "0");
        if (!evidenceCodes.has(code) && !hidden.has(code)) unreportedCodes.push(code);
      }
    }
    return {
      ...row,
      slots: [...row.slots],
      reviews: rowReviews.sort((a,b) => Number(a.slotCode) - Number(b.slotCode)),
      unreportedCodes,
      reviewByCode,
    };
  });
}
