/**
 * Current operational cash month in Libya. Historical records stay in the ledger,
 * but should not be presented as today's uncounted cash by default.
 */
export function currentLibyaCashMonth(now: Date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Tripoli",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) throw new Error("Could not determine the Libya cash month.");
  const startDate = `${year}-${month}-01`;
  return {
    startDate,
    // Libya is UTC+02:00 in this operating period. Use a real offset in
    // timestamptz comparisons rather than interpreting a date as UTC midnight.
    startTimestamp: `${startDate}T00:00:00+02:00`,
    label: new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Tripoli", month: "long", year: "numeric",
    }).format(now),
  };
}

/** Inclusive calendar dates for a Tripoli business month. */
export function cashMonthRange(month: string) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, number] = month.split("-").map(Number);
  return { start: month + "-01", end: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) };
}

export function shiftCashMonth(month: string, delta: number) {
  if (!cashMonthRange(month)) return month;
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7);
}

type CashHistoryParams = Record<string, string | string[] | undefined>;
const historyKeys = ["scope", "month", "date_from", "date_to", "status", "machine_id", "operator_id", "page", "pageSize"] as const;

export function cashHistoryHref(params: CashHistoryParams) {
  const query = new URLSearchParams();
  for (const key of historyKeys) {
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value) query.set(key, value);
  }
  const suffix = query.toString();
  return "/cash-collections" + (suffix ? "?" + suffix : "");
}

/** Only internal list destinations are allowed; direct links return to the removal month. */
export function cashCollectionReturnHref(returnTo: string | undefined, collectedAt: string | null | undefined) {
  if (typeof returnTo === "string" && (returnTo === "/cash-collections/report" || returnTo.startsWith("/cash-collections/report?"))) {
    const query = new URLSearchParams(returnTo.slice("/cash-collections/report?".length));
    const allowed = new URLSearchParams();
    for (const key of ["from_date","from_time","to_date","to_time","threshold"]) { const value=query.get(key); if(value)allowed.set(key,value); }
    const suffix=allowed.toString();
    return "/cash-collections/report"+(suffix?"?"+suffix:"");
  }
  if (typeof returnTo === "string" && (returnTo === "/cash-collections/count" || returnTo.startsWith("/cash-collections/count?"))) {
    const query = new URLSearchParams(returnTo.slice("/cash-collections/count?".length));
    return cashCountHistoryHref({ month: query.get("month") ?? undefined, view: query.get("view") ?? undefined,
      page: query.get("page") ?? undefined, pageSize: query.get("pageSize") ?? undefined });
  }
  if (typeof returnTo === "string" && (returnTo === "/cash-collections" || returnTo.startsWith("/cash-collections?"))) {
    const query = new URLSearchParams(returnTo.slice("/cash-collections?".length));
    const allowed: CashHistoryParams = {};
    for (const key of historyKeys) allowed[key] = query.get(key) ?? undefined;
    return cashHistoryHref(allowed);
  }
  if (collectedAt && Number.isFinite(Date.parse(collectedAt))) {
    return cashHistoryHref({ month: currentLibyaCashMonth(new Date(collectedAt)).startDate.slice(0, 7) });
  }
  return "/cash-collections";
}

export type CashCountView = "waiting" | "counted" | "all";

export function resolveCashCountMonth(month: string | undefined, view: string | undefined, now = new Date()) {
  const current = currentLibyaCashMonth(now).startDate.slice(0, 7);
  const selected = month && cashMonthRange(month) && month <= current ? month : current;
  const selectedView: CashCountView = view === "waiting" || view === "counted" || view === "all"
    ? view : selected === current ? "waiting" : "all";
  return { current, selected, view: selectedView, range: cashMonthRange(selected)! };
}

/** A separate photo/count view uses a strictly allowlisted internal URL. */
export function cashCountHistoryHref(params: CashHistoryParams) {
  const query = new URLSearchParams();
  for (const key of ["month", "view", "page", "pageSize"] as const) {
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value) query.set(key, value);
  }
  const suffix = query.toString();
  return "/cash-collections/count" + (suffix ? "?" + suffix : "");
}
