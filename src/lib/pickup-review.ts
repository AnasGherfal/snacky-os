type Group = {
  routeStopId: string;
  machineId: string | null;
  items: readonly { productId: string; productName: string; confirmedQty: number; availableStorageQty: number }[];
};
type Extra = { id: string; productId: string; targetStopId: string; quantity: number };
type Product = { name: string; availableStorageQty: number };

// One warehouse balance per product, even when several machines use it.
// This is a preview only. The ledger checks availability again at submission.
export function reviewPickup(groups: readonly Group[], extras: readonly Extra[],
  catalog: ReadonlyMap<string, Product>, stockKnown: boolean) {
  const totals = new Map<string, {name: string; units: number; available: number}>();
  const destinations = new Set(groups.filter(g => g.machineId).map(g => g.routeStopId));
  const unresolved = new Set<string>();
  let totalUnits = 0;
  function add(id: string, units: number, name: string, available: number) {
    const row = totals.get(id) ?? {name, units: 0, available};
    row.units += units;
    totalUnits += units;
    totals.set(id, row);
  }
  for (const group of groups) {
    for (const line of group.items) {
      add(line.productId, line.confirmedQty, line.productName, line.availableStorageQty);
    }
  }
  for (const extra of extras) {
    if (extra.quantity <= 0) continue;
    if (!extra.productId || !destinations.has(extra.targetStopId)) {
      unresolved.add(extra.id);
      continue;
    }
    const product = catalog.get(extra.productId);
    add(extra.productId, extra.quantity, product?.name ?? extra.productId, product?.availableStorageQty ?? Infinity);
  }
  const shortages = stockKnown
    ? [...totals].filter(([, row]) => row.units > row.available)
        .map(([id, row]) => ({id, ...row, short: row.units - row.available}))
    : [];
  return {totalUnits, unresolved, shortages};
}
