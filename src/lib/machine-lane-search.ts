import { productSearch } from "./route-pickup-checklist.ts";
import { selectionDisplayCode } from "./xy-machine-layout-groups.ts";
import { hasXyAssignedProduct } from "./xy-layout-evidence.ts";

type Slot = {
  slotCode: string;
  productName: string;
  productId?: string | null;
  vmsProductId: string | null;
  capacity: number;
  sourceState?: string;
};
type Product = {name: string; sku?: string | null; barcode?: string | null; brand?: string | null};
type Status = {status: string; requested?: {productId?: string; productName?: string}};
export type LaneResult = {
  code: string; label: string; row: number; current: string; replacement?: string;
  terms: (string | null | undefined)[][];
};

// Search indexes only existing editor cards. A numeric alias must identify a
// single vendor selection. Keep its original code for navigation.
export function indexMachineLanes(
  rows: readonly {rowIndex: number; slots: readonly Slot[]}[],
  hidden: readonly {slot_code: string}[],
  catalog: ReadonlyMap<string, Product>,
  selections: Record<string, string>,
  statuses: Record<string, Status>,
) {
  const excluded = new Set(hidden.map(item => selectionDisplayCode(item.slot_code)));
  const seen = new Set<string>();
  const lanes: LaneResult[] = [];
  for (const row of rows) {
    for (const slot of row.slots) {
      const code = slot.slotCode;
      const label = selectionDisplayCode(code);
      if (seen.has(label)) excluded.add(label);
      seen.add(label);
      if (!/^\d{3}$/.test(label) || Number(label) < 1 || Number(label) > 60 ||
          !hasXyAssignedProduct(slot.vmsProductId) || !(slot.capacity > 0) || slot.sourceState === "unverified") continue;
      const status = statuses[code];
      const request = status?.status === "pending" || status?.status === "error" ? status.requested : undefined;
      const targetId = selections[code] ?? request?.productId;
      const target = targetId ? catalog.get(targetId) : undefined;
      const current = slot.productName;
      const original = slot.productId ? catalog.get(slot.productId) : undefined;
      const name = target?.name ?? (selections[code] ? undefined : request?.productName);
      const replacement = name && name !== current ? name : undefined;
      lanes.push({code, label, current, replacement, row:row.rowIndex,
        terms:[[current, original?.name, original?.sku, original?.barcode, original?.brand],
          [replacement, target?.sku, target?.barcode, target?.brand]]});
    }
  }
  return lanes.filter(lane => !excluded.has(lane.label));
}

export function findMachineLanes(lanes: readonly LaneResult[], input: string) {
  const query = input.trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16));
  if (!query) return [];
  if (/^\d{1,4}$/.test(query)) return lanes.filter(lane => lane.label === selectionDisplayCode(query));
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  const matches = productSearch(query);
  return lanes.filter(lane => lane.terms.some(matches));
}
