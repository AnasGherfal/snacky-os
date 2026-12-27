type PickupProductRow = {
  productName: string;
  productCategory?: string | null;
  productBrand?: string | null;
  sortKey?: string | number | null;
};

export type RouteDisplayItem = {
  productName: string;
  productCategory?: string | null;
  productBrand?: string | null;
  quantity?: number;
  checked?: boolean;
  sortKey?: string | number | null;
};

export type RouteDisplayGroup<T extends RouteDisplayItem = RouteDisplayItem> = {
  groupKey: RouteProductGroupKey;
  groupLabel: string;
  items: T[];
  totalQuantity: number;
  checkedCount: number;
  itemCount: number;
  defaultExpanded: boolean;
};

type RouteProductGroupKey = "chips" | "drinks" | "chocolates" | "other";

const GROUP_ORDER: RouteProductGroupKey[] = ["chips", "drinks", "chocolates", "other"];
const GROUP_LABELS: Record<RouteProductGroupKey, string> = {
  chips: "Chips",
  drinks: "Drinks",
  chocolates: "Chocolates",
  other: "Other",
};
const FEATURED_GROUPS = new Set<RouteProductGroupKey>(["chips", "drinks", "chocolates"]);

function normalizedText(value: string | null | undefined) {
  return String(value ?? "").trim().toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}
function normalizedSortKey(value: string | number | null | undefined) {
  return String(value ?? "").trim().toLowerCase();
}

// Explicit product families take precedence over legacy imported categories,
// which sometimes label chips as drinks or Almarai chocolate milk as chocolate.
// Match names and brands only at this stage; never classify by misleading category text.
const DORITOS_ALIASES = /\bdoritos\b|دوريتوس/;
const MR_CRUNCH_ALIASES = /\bmr[.\s-]*(?:crunch|cruch)\b|\btarboo(?:sh|uch)\b|\btarboush\b|طربوش/;
const SPUDS_ALIASES = /\bspuds\b/;
const POPCORN_ALIASES = /\bpop[\s-]*corn\b|فشار/;
const OTHER_CHIPS = /\b(?:chips?|crisps|tiger|pringles|pringez|takis|shocks potato|pretzels)\b|شيبس|رقائق/;
const DRINK_FAMILIES = [
  /\b(?:x[!\s-]*r|exar)\b/,
  /\bpepsi\b/,
  /\bvitrac\b/,
  /\bexo\b|\bxo energy\b/,
  /\bmax[\s-]*fly\b/,
  /\balmarai\b|المرعي|مراعى/,
  /\bschweppes\b/,
  /\b(?:mr[.\s-]*power|m[.\s-]*power|7up|7 up|mirinda|barbican|kinza|shani|suntop|caesar|caser|freez|prime|rani|sirma|shark|fruity|natural grape|lavazza|torabika|shada up)\b/,
  /\b(?:drinks?|juice|cola|soda|beverage|milk|dairy|yogurt|yoghurt|laban|coffee|tea)\b|مشروب|عصير|حليب|لبن/,
  /\bwater\b|ماء|مياه/,
];
const SWEET_FAMILIES = [
  /\b(?:wafer\s+)?rolls?\b|رول/,
  /\blaviva\b/,
  /\bsnickers\b|\bscnikers\b/,
  /\bluppo\b|\blupo\b/,
  /\b(?:cakes?|brownies|brioche|croissant|corissant|pastry|bakery|bread|toast)\b|كيك|بريوش|كرواسون/,
  /\bgo[\s-]*on\b/,
  /\bgardena\b/,
  /\bmilka\b/,
  /\bkinder\b/,
  /\bbebeto\b/,
  /\b(?:maltesers?|galaxy|twix|said|maestro|bounty|kitkat|kit kat|mars|m&m|toblerone|mrbeast|duplo|cote d.or|haribo|skittles|sweeto|yupi|gummy|gummies|candy|jelly|lollipop|biscuits?|cookies|wafer|chocolate|choco|cocoa|bonbon|souffle)\b|شوكولاتة|حلوى|جيلي|مصاصة|علكة/,
];
const CHIP_FAMILIES = [DORITOS_ALIASES, MR_CRUNCH_ALIASES, SPUDS_ALIASES, POPCORN_ALIASES, OTHER_CHIPS];

function firstMatch(text: string, patterns: RegExp[]) {
  return patterns.findIndex(pattern => pattern.test(text));
}

function productFamily(productName: string, productCategory?: string | null, productBrand?: string | null): { group: RouteProductGroupKey; rank: number } {
  const text = normalizedText(productName + " " + (productBrand ?? ""));
  const chip = firstMatch(text, CHIP_FAMILIES);
  if (chip >= 0) return { group: "chips", rank: chip };
  // Explicit exceptions before generic words: GoOn Energy is a snack,
  // Bebeto Cola/Watermelon are candy, and chocolate milk is a drink.
  const drink = firstMatch(text, DRINK_FAMILIES);
  const sweet = firstMatch(text, SWEET_FAMILIES);
  if (drink >= 0 && drink <= 7) return { group: "drinks", rank: drink };
  if (sweet >= 0 && sweet <= 9) return { group: "chocolates", rank: sweet };
  if (drink >= 0) return { group: "drinks", rank: drink };
  if (sweet >= 0) return { group: "chocolates", rank: sweet };

  const category = normalizedText(productCategory);
  if (/^(?:chips?|crisps|doritos|tiger|popcorn)$/.test(category)) return { group: "chips", rank: CHIP_FAMILIES.length };
  if (/^(?:drink|drinks|beverage|beverages|water|dairy)$/.test(category)) return { group: "drinks", rank: DRINK_FAMILIES.length };
  if (/^(?:chocolate|chocolates|candy|sweets|bakery|cake)$/.test(category)) return { group: "chocolates", rank: SWEET_FAMILIES.length };
  return { group: "other", rank: 0 };
}
function groupKeyForProduct(productName: string, productCategory?: string | null, productBrand?: string | null): RouteProductGroupKey {
  return productFamily(productName, productCategory, productBrand).group;
}
function groupRank(groupKey: RouteProductGroupKey) {
  return GROUP_ORDER.indexOf(groupKey);
}
function featureRank(productName: string, productCategory?: string | null, productBrand?: string | null) {
  return productFamily(productName, productCategory, productBrand).rank;
}

function compareRouteProductRows(a: PickupProductRow & { productBrand?: string | null }, b: PickupProductRow & { productBrand?: string | null }) {
  const aGroup = groupKeyForProduct(a.productName, a.productCategory, a.productBrand);
  const bGroup = groupKeyForProduct(b.productName, b.productCategory, b.productBrand);
  const groupDifference = groupRank(aGroup) - groupRank(bGroup);
  if (groupDifference) return groupDifference;

  const featuredDifference = featureRank(a.productName, a.productCategory, a.productBrand) - featureRank(b.productName, b.productCategory, b.productBrand);
  if (featuredDifference) return featuredDifference;

  const nameDifference = normalizedText(a.productName).localeCompare(normalizedText(b.productName));
  if (nameDifference) return nameDifference;

  const categoryDifference = normalizedText(a.productCategory ?? "").localeCompare(normalizedText(b.productCategory ?? ""));
  if (categoryDifference) return categoryDifference;

  return normalizedSortKey(a.sortKey).localeCompare(normalizedSortKey(b.sortKey));
}

export function routeProductGroupLabel(productName: string, productCategory?: string | null, productBrand?: string | null) {
  return GROUP_LABELS[groupKeyForProduct(productName, productCategory, productBrand)];
}

export function pickupProductPriorityGroup(productName: string) {
  const text = normalizedText(productName);
  if (DORITOS_ALIASES.test(text)) return 1;
  if (MR_CRUNCH_ALIASES.test(text)) return 2;
  if (SPUDS_ALIASES.test(text)) return 3;
  if (POPCORN_ALIASES.test(text)) return 4;
  return 5;
}

export function comparePickupProductRows<T extends PickupProductRow>(a: T, b: T) {
  return compareRouteProductRows(
    { ...a },
    { ...b },
  );
}

export function compareCatalogProducts(a: { name: string; category?: string | null; brand?: string | null; id?: string | null }, b: { name: string; category?: string | null; brand?: string | null; id?: string | null }) {
  return comparePickupProductRows(
    { productName: a.name, productCategory: a.category, productBrand: a.brand, sortKey: a.id },
    { productName: b.name, productCategory: b.category, productBrand: b.brand, sortKey: b.id },
  );
}

export function sortPickupProductRows<T extends PickupProductRow>(rows: T[]) {
  return [...rows].sort(comparePickupProductRows);
}

export function groupRouteItemsForDisplay<T extends RouteDisplayItem>(items: T[]) {
  const grouped = new Map<RouteProductGroupKey, T[]>();
  items.forEach((item) => {
    const groupKey = groupKeyForProduct(item.productName, item.productCategory, item.productBrand);
    grouped.set(groupKey, [...(grouped.get(groupKey) ?? []), item]);
  });

  return GROUP_ORDER
    .map((groupKey): RouteDisplayGroup<T> | null => {
      const groupItems = grouped.get(groupKey) ?? [];
      if (!groupItems.length) return null;
      const sortedItems = [...groupItems].sort((a, b) => compareRouteProductRows(a, b));
      return {
        groupKey,
        groupLabel: GROUP_LABELS[groupKey],
        items: sortedItems,
        totalQuantity: sortedItems.reduce((sum, item) => sum + Math.max(0, Number(item.quantity ?? 0)), 0),
        checkedCount: sortedItems.reduce((sum, item) => sum + (item.checked ? 1 : 0), 0),
        itemCount: sortedItems.length,
        defaultExpanded: FEATURED_GROUPS.has(groupKey),
      };
    })
    .filter((group): group is RouteDisplayGroup<T> => Boolean(group));
}


/** Presentation only. Search and remaining-only views never change the
 * selected stop scope, acknowledged line IDs or the submission quantities. */
export function filterPickupItemsForDisplay<T extends {
  routeStopItemId: string;
  productName: string;
  productCategory?: string | null;
  sku?: string | null;
}>(items: readonly T[], query: string, remainingOnly: boolean, checkedIds: ReadonlySet<string>): T[] {

  const matches = productSearch(query);
  return items.filter(item => {
    if (remainingOnly && checkedIds.has(item.routeStopItemId)) return false;
    return matches([item.productName, item.productCategory, item.sku]);
  });
}

// Use the same forgiving search at the shelf, in storage and at the machine.
// Keep SKU boundaries intact and never change the product IDs used for stock.
function searchKey(value: string) {
  return normalizedText(value)
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632))
    .replace(/[أإآ]/g, "ا")
    .replace(/x[!i]r/g, "xir")
    .replace(/اكس[ ]*ا?ير/g, "xir")
    .replace(/زيرو/g, "zero")
    .replace(/جو[ ]*اون/g, "goon");
}

export function productSearch(query: string) {
  const terms = searchKey(query).trim().split(/\s+/).filter(Boolean);
  return (fields: readonly (string | undefined | null)[]) => {
    if (!terms.length) return true;
    const text = searchKey(fields.join(" "));
    return terms.every(term => text.includes(term));
  };
}

type ShelfGroup = {
  routeStopId: string;
  machineName: string;
  items: readonly { productId: string; productName: string; confirmedQty: number; routeStopItemId: string }[];
};

// Read-only rollup. Individual stop lines remain the only acknowledgement and write units.
export function shelfTotals(groups: readonly ShelfGroup[], checked: ReadonlySet<string>) {
  const totals = new Map<string, {
    id: string; name: string; units: number; remaining: number; stops: Map<string, {name:string; units:number}>;
  }>();
  for (const group of groups) {
    for (const item of group.items) {
      const total = totals.get(item.productId) ?? {
        id: item.productId, name: item.productName, units: 0, remaining: 0, stops: new Map(),
      };
      const stop = total.stops.get(group.routeStopId) ?? { name: group.machineName, units: 0 };
      total.units += item.confirmedQty;
      if (!checked.has(item.routeStopItemId)) total.remaining += item.confirmedQty;
      stop.units += item.confirmedQty;
      total.stops.set(group.routeStopId, stop);
      totals.set(item.productId, total);
    }
  }
  return [...totals.values()].filter(total => total.stops.size > 1);
}
