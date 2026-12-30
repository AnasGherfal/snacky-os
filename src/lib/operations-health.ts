// Hour keys are UTC epoch hours. Opening windows are Tripoli local minutes.
export type Hour = {
  slots: number;
  batches: number;
  units: number;
  sales: number;
};
export type Evidence = {
  id: string;
  name: string;
  active: boolean;
  windows: (number[] | null)[] | null;
  days: number[];
  excluded: string[];
  pause: string | null;
  status: string | null;
  checked: string | null;
  lastOnline: string | null;
  samples: number;
  online: number;
  offlineRun: number;
  stockAt: string | null;
  slots: number;
  stocked: number;
  expected: number;
  decrease: string | null;
  sale: string | null;
  failed: number;
  pending: number;
  conflicts?: number;
  changes?:
    | { id: string; lane: string; kind: string; state: string; at: string }[]
    | null;
  verified: string | null;
  hours: Record<string, Hour>;
  minimum: number;
  threshold: number;
  salesReady: boolean;
  margin?: number | null;
};
const H = 3600000;
const ms = (s: string | null) => Date.parse(s ?? "");
export function access(e: Evidence, now: number) {
  const local = new Date(now + 2 * H),
    day = local.toISOString().slice(0, 10),
    dow = local.getUTCDay();
  if (!e.active || e.excluded.includes(day) || (e.pause && day <= e.pause))
    return "closed";
  if (!e.windows) return e.days.includes(dow || 7) ? "unknown" : "closed";
  const w = e.windows[dow];
  if (!w) return "unknown";
  if (!w.length) return "closed";
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (minute < w[0] || minute >= w[1]) return "closed";
  return "open";
}
export function assess(e: Evidence, now: number) {
  const fresh = (s: string | null) => ms(s) <= now && now - ms(s) <= 25 * 60000;
  const open = access(e, now);
  const network = fresh(e.checked)
    ? e.status === "1"
      ? "online"
      : e.status === "0"
        ? "offline"
        : "unknown"
    : "unknown";
  const stock = fresh(e.stockAt) && e.expected > 0 && e.slots >= e.expected;
  const unexpected =
    open === "open" &&
    network === "offline" &&
    e.offlineRun >= 2 &&
    e.samples >= 12 &&
    e.online / e.samples >= 0.8;
  const end = Math.floor(now / H);
  const history = e.hours;
  const reliable = (h: Hour) =>
    h && h.batches >= 3 && h.slots >= e.expected * 0.9;
  const demand = (width: number) => {
    const totals: number[] = [],
      transactions: number[] = [];
    for (let week = 1; week <= 8; week++) {
      let units = 0,
        sales = 0,
        complete = true;
      for (let i = 1; i <= width; i++) {
        const k = end - week * 168 - i,
          h = history[k];
        if (access(e, k * H) !== "open") {
          complete = false;
          sales = 0;
          break;
        }
        if (!reliable(h)) complete = false;
        units += h?.units ?? 0;
        sales += h?.sales ?? 0;
      }
      if (complete) totals.push(units);
      transactions.push(sales);
    }
    // Require repeat activity and a recent match. Zero transaction rows
    // cannot establish sales coverage, so only use them as positive evidence.
    const typical = (a: number[]) =>
      a.length >= 3 &&
      a.slice(0, 2).some((n) => n > 0) &&
      a.filter((n) => n > 0).length >= a.length * 0.75
        ? [...a].sort((a, b) => a - b)[Math.floor((a.length - 1) / 2)]
        : 0;
    return {
      units: typical(totals),
      sales: typical(transactions),
      days: totals.length,
    };
  };
  let gap = null as null | {
    hours: number;
    units: number;
    sales: number;
    days: number;
  };
  if (
    open === "open" &&
    network === "online" &&
    stock &&
    e.stocked >= 4 &&
    !e.pending
  ) {
    for (let i = 1; i <= 8; i++) {
      const t = (end - i) * H,
        h = history[end - i];
      if (
        access(e, t) !== "open" ||
        !reliable(h) ||
        h.units ||
        h.sales ||
        ms(e.sale) >= t ||
        ms(e.decrease) >= t
      )
        break;
      if (i < e.minimum) continue;
      const d = demand(i);
      if (d.units >= e.threshold || (e.salesReady && d.sales >= e.threshold)) {
        gap = { hours: i, ...d };
        break;
      }
    }
  }
  const signal = !e.active
    ? "inactive"
    : unexpected
      ? "offline"
      : gap
        ? "quiet"
        : open === "closed"
          ? "closed"
          : network === "offline"
            ? "check"
            : !stock || network === "unknown" || open === "unknown"
              ? "unknown"
              : e.conflicts
                ? "conflict"
                : e.pending
                  ? "sync"
                  : !e.stocked
                    ? "empty"
                    : e.failed
                      ? "failed"
                      : "normal";
  const baseline = demand(1);
  const confidence =
    unexpected && e.samples >= 24
      ? "high"
      : unexpected || gap
        ? "moderate"
        : "limited";
  const forecast =
    gap &&
    gap.units > 0 &&
    Number.isFinite(e.margin) &&
    e.margin != null &&
    e.margin > 0
      ? Math.round(gap.units * e.margin * 100) / 100
      : null;
  return {
    signal,
    open,
    network,
    stock,
    gap,
    baseline,
    unexpected,
    confidence,
    forecast,
  };
}
export function simultaneous(rows: Evidence[], now: number) {
  return rows
    .filter(
      (e) =>
        assess(e, now).unexpected &&
        ms(e.lastOnline) <= now &&
        now - ms(e.lastOnline) <= 45 * 60000,
    )
    .map((e) => e.id)
    .sort();
}
export function recovery(
  e: Evidence,
  after: string,
  kind: string,
  now: number,
) {
  const a = assess(e, now);
  if (
    !e.active ||
    a.network !== "online" ||
    ms(e.checked) <= ms(after) ||
    e.pending
  )
    return "pending";
  if (kind === "offline") return "connected";
  if (kind === "sync")
    return !e.conflicts && ms(e.verified) > ms(after) ? "verified" : "pending";
  if (ms(e.sale) > ms(after) && ms(e.sale) <= now) return "sale";
  if (a.stock && ms(e.decrease) > ms(after) && ms(e.decrease) <= now)
    return "movement";
  return a.open === "closed" ? "inspection" : "pending";
}
