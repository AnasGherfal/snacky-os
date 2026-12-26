type Observed = {
  currentQty: number; capacity: number; priceLyd: number | null; vmsProductId: string | null;
};
type Lane = Observed & {
  slotCode: string; liveStockKnown?: boolean; sourceState?: string;
};
type Draft = {
  lanes: readonly Lane[];
  baseline: Record<string, Observed>;
  quantities: Record<string, number>;
  prices: Record<string, number>;
  products: Record<string, string>;
  statuses: Record<string, { status: string }>;
};

// Only combine plain counts from a current, unique physical lane. Other drafts
// keep the single-lane flow, including all relabels and pending parent changes.
export function readyCounts(draft: Draft) {
  return Object.entries(draft.quantities).flatMap(([slotCode, finalQty]) => {
    const status = draft.statuses[slotCode]?.status;
    if ((status && status !== "verified") || Object.hasOwn(draft.products,slotCode)
        || Object.hasOwn(draft.prices,slotCode)) return [];
    const matches = draft.lanes.filter(row => Number(row.slotCode) === Number(slotCode));
    const lane = matches[0];
    const observed = draft.baseline[slotCode];
    if (!observed || matches.length !== 1 || lane.slotCode !== slotCode
        || lane.sourceState !== "live" || lane.liveStockKnown === false
        || !lane.vmsProductId || !Number.isSafeInteger(lane.currentQty)
        || lane.currentQty < 0 || lane.currentQty > lane.capacity
        || !Number.isSafeInteger(finalQty) || finalQty < 0 || finalQty > lane.capacity
        || lane.capacity <= 0 || lane.capacity !== observed.capacity
        || lane.currentQty !== observed.currentQty || lane.priceLyd !== observed.priceLyd
        || lane.vmsProductId !== observed.vmsProductId) return [];
    return [{slotCode, finalQty, observedQty: observed.currentQty, observedPrice: observed.priceLyd,
      observedCapacity: observed.capacity, expectedVmsProductId: lane.vmsProductId}];
  });
}

export function confirmedBatch(payload: {ok?: boolean; queued?: number; syncStatus?: string}, expected: number) {
  return expected > 0 && payload.ok === true && payload.queued === expected && payload.syncStatus === "pending";
}
