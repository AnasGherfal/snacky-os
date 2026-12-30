import { planWholeBoxes } from "./purchase-boxes.ts";
import type { RestockShoppingListItem } from "./restock-shopping-list.ts";
type Site = {
  name: string;
  days: number[];
  units: number;
  capacity: number;
  lanes: number;
  sold: number | null;
  valid: boolean;
  fresh: boolean;
  excluded: string[] | null;
  pause: string | null;
  calendar: string | null;
};
export type SupplyRow = {
  id: string;
  name: string;
  pack: number | null;
  price: number | null;
  cost: number | null;
  previous: number | null;
  physical: number;
  custody: number;
  reserved: number;
  negative: boolean | null;
  cases: number;
  supplier: string | null;
  lead: number | null;
  sites: Site[] | null;
};
export type SupplyReport = {
  day: string;
  start: string | null;
  end: string | null;
  items: SupplyRow[];
  unmapped: number;
};
const DAY = 86400000;
const time = (s: string) => Date.parse(s + "T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const units = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
function open(site: Site, day: string) {
  if (site.excluded?.includes(day) || (site.pause && day <= site.pause))
    return false;
  let scheduled = site.days.includes(new Date(time(day)).getUTCDay() || 7);
  for (const rule of (site.calendar ?? "").split(/\r?\n/)) {
    const match =
      /^@(closed|open)\s+(\d{4}-\d\d-\d\d)(?:\s*\.\.\s*(\d{4}-\d\d-\d\d))?$/i.exec(
        rule.trim(),
      );
    if (match && day >= match[2] && day <= (match[3] ?? match[2])) {
      if (match[1].toLowerCase() === "closed") return false;
      if (!match[3]) scheduled = true;
    }
  }
  return scheduled;
}
export function supplyReview(report: SupplyReport) {
  const now = time(report.day),
    untilSaturday = (6 - new Date(now).getUTCDay() + 7) % 7;
  const start = report.start ? time(report.start) : NaN,
    end = report.end ? time(report.end) : NaN;
  const span = (end - start) / DAY + 1;
  const current = span >= 7 && span <= 31 && end <= now && now - end <= 7 * DAY;
  // Cover the gap to the upcoming shopping run and the cycle after it.
  const horizon = untilSaturday + 7;
  const rows = report.items
    .map((item) => {
      let incomplete = !current || !item.sites?.length,
        installed = 0,
        projected = 0;
      const need = Array(horizon).fill(0) as number[];
      const pressure: string[] = [];
      for (const site of item.sites ?? []) {
        if (
          !current ||
          !site.fresh ||
          !site.valid ||
          !units(site.sold) ||
          !units(site.units) ||
          !units(site.capacity) ||
          site.units > site.capacity ||
          site.capacity === 0 ||
          !site.days?.length
        ) {
          incomplete = true;
          continue;
        }
        const observed = Array.from({ length: span }, (_, i) =>
          iso(start + DAY * i),
        ).filter((d) => open(site, d)).length;
        if (!observed) {
          incomplete = true;
          continue;
        }
        installed += site.units;
        const rate = Number(site.sold) / observed;
        let demand = 0;
        for (let i = 0; i < horizon; i++) {
          if (open(site, iso(now + DAY * i))) demand += rate;
          need[i] += Math.max(0, Math.ceil(demand - 1e-9) - site.units);
        }
        projected += demand;
        if (demand > site.capacity && site.units === 0)
          pressure.push(site.name);
      }
      const count =
        !!item.negative ||
        !units(item.physical) ||
        !units(item.reserved) ||
        !units(item.custody) ||
        item.cases >= 2;
      const free = Math.max(0, item.physical - item.reserved);
      // Existing route commitments can satisfy the same forecast. Don't add
      // them twice. Custody is never available stock or assumed delivered.
      const invalid =
        !!item.negative ||
        !units(item.physical) ||
        !units(item.reserved) ||
        !units(item.custody);
      if (invalid) incomplete = true;
      const required = invalid
        ? 0
        : Math.max(
            0,
            Math.max(item.reserved, need[horizon - 1]) - item.physical,
          );
      const packed = planWholeBoxes(required, item.pack);
      const by = need.findIndex((n) => n > item.physical);
      const days = item.reserved > item.physical ? 0 : by;
      const arrival = days < 0 ? null : iso(now + DAY * days);
      const orderBy =
        days < 0 || !units(item.lead)
          ? null
          : iso(now + DAY * (days - Number(item.lead)));
      const margin =
        item.price != null &&
        item.price > 0 &&
        item.cost != null &&
        item.cost > 0
          ? item.price - item.cost
          : null;
      const cost =
        item.cost && item.cost > 0 && packed.purchaseUnits
          ? Math.round(packed.purchaseUnits * item.cost * 100) / 100
          : null;
      const marginRisk = margin !== null && margin <= 0;
      const review =
        incomplete ||
        count ||
        packed.boxSizeMissing ||
        margin === null ||
        marginRisk ||
        item.custody > 0 ||
        item.reserved > 0;
      const emergency = required > 0 && days >= 0 && days < untilSaturday;
      const proposal: RestockShoppingListItem | null =
        !incomplete &&
        !marginRisk &&
        margin !== null &&
        packed.purchaseUnits &&
        packed.caseQuantity &&
        packed.suggestedBoxesQty
          ? {
              productId: item.id,
              name: item.name,
              suggestedQty: packed.purchaseUnits,
              purchaseUnit: "box",
              unitsPerBox: packed.caseQuantity,
              boxesQty: packed.suggestedBoxesQty,
              lastPurchaseCost: item.cost,
              status: "service-cycle",
            }
          : null;
      return {
        ...item,
        ...packed,
        estimatedCost: cost,
        projected: Math.ceil(projected - 1e-9),
        pressure,
        free,
        required,
        days,
        arrival,
        orderBy,
        installed,
        incomplete,
        count,
        emergency,
        margin,
        marginRisk,
        review,
        proposal,
        draft: review ? null : proposal,
      };
    })
    .sort(
      (a, b) =>
        Number(b.emergency) - Number(a.emergency) ||
        Number(b.count) - Number(a.count) ||
        b.cases - a.cases ||
        b.required - a.required,
    );
  return {
    rows,
    shoppingDay: iso(now + DAY * untilSaturday),
    through: iso(now + DAY * (horizon - 1)),
    current,
  };
}
