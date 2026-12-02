/**
 * Reconcile saved, cash-only XY pickup windows with their own physical counts.
 * The reporting period selects removals, not order dates or count-entry dates.
 * Amounts are integer cents; missing and stale evidence is never zero.
 */
export type CashReportParams = Record<string, string | string[] | undefined>;
export const CASH_REPORT_PATH = "/cash-collections/report";
const keys = ["from_date", "from_time", "to_date", "to_time", "threshold"] as const;
export function cashRemovalReportHref(params: CashReportParams) {
  const q = new URLSearchParams();
  for (const k of keys) {
    const raw = params[k], v = Array.isArray(raw) ? raw[0] : raw;
    if (v) q.set(k, v);
  }
  const suffix = q.toString();
  return CASH_REPORT_PATH + (suffix ? "?" + suffix : "");
}
function one(v: string | string[] | undefined) { return Array.isArray(v) ? v[0] : v; }
function validDate(s: string) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T12:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === s;
}
const validTime = (s: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
export function resolveCashRemovalRange(params: CashReportParams, now = new Date()) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit" });
  const parts = date.formatToParts(now);
  const val = (k: string) => parts.find(p => p.type === k)?.value;
  const today = val("year")+"-"+val("month")+"-"+val("day");
  const first = today.slice(0,7)+"-01";
  const prev = new Date(first+"T12:00:00Z");
  prev.setUTCMonth(prev.getUTCMonth()-1);
  const previous = { from_date: prev.toISOString().slice(0,10), from_time: "00:00", to_date: first, to_time: "23:59" };
  const current = { from_date: first, from_time: "00:00", to_date: today, to_time: "23:59" };
  const preset = one(params.period) === "current" ? current : previous;
  const values = {
    from_date: one(params.from_date) ?? preset.from_date,
    from_time: one(params.from_time) ?? preset.from_time,
    to_date: one(params.to_date) ?? preset.to_date,
    to_time: one(params.to_time) ?? preset.to_time,
    threshold: one(params.threshold) ?? "100",
  };
  const valid = validDate(values.from_date) && validDate(values.to_date) && validTime(values.from_time) && validTime(values.to_time)
    && values.from_date+"T"+values.from_time <= values.to_date+"T"+values.to_time
    && /^\d{1,7}(?:\.\d{1,2})?$/.test(values.threshold) && Number(values.threshold)>0;
  const from = valid ? values.from_date+"T"+values.from_time+":00+02:00" : null;
  // The entire selected closing minute is included, with no lost fractional seconds.
  const toExclusive = valid ? new Date(Date.parse(values.to_date+"T"+values.to_time+":00+02:00")+60_000).toISOString() : null;
  return { values, previous, current, valid, from, toExclusive, threshold: valid ? Math.round(Number(values.threshold)*100) : 10000 };
}
type Relation<T> = T | T[] | null | undefined;
type Person = { id?: string; full_name?: string | null };
type Machine = { id?: string; name?: string | null; machine_code?: string | null };
export type ReportMachineLine = {
  machine_id: string;
  machine?: Relation<Machine>;
  expectation_metadata?: Record<string, unknown> | null;
  counted_amount_lyd?: number | string | null;
};
export type CashReportCollection = {
  id: string; collected_at: string; counted_at: string | null;
  actual_cash_collected: number | string | null; custody_status: string;
  machine_id: string | null; operator_id: string | null; counted_by?: string | null;
  operator?: Relation<Person>; counter?: Relation<Person>; machine?: Relation<Machine>;
  machine_links: ReportMachineLine[] | null; notes?: string | null; voided_at?: string | null;
};
export type ReportBoundary = { id: string; collected_at: string; machine_links: {machine_id: string}[] | null };
export type CashReportRow = {
  id: string; removedAt: string; countedAt: string | null; machineKey: string;
  machine: string; operatorKey: string; operator: string; counter: string;
  cash: number | null; xy: number | null; difference: number | null;
  status: "paired" | "missing_xy" | "stale_xy" | "uncounted" | "grouped" | "unlinked";
  quality: "provisional" | "owner_reported_exact_window" | null;
  startAt: string | null; endAt: string; timeApproximate: boolean;
};
const related = <T>(v: Relation<T>): T | null => Array.isArray(v) ? v[0] ?? null : v ?? null;
function amount(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const n = Number(value), cents = Math.round(n*100);
  return Number.isFinite(n) && n>=0 && Number.isSafeInteger(cents) && Math.abs(n*100-cents)<0.0001 ? cents : null;
}
/** Preserve microsecond precision for the saved and current timestamp identities. */
function micros(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = Date.parse(value);
  if (!Number.isFinite(m)) return null;
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(value)?.[1] ?? "";
  return m*1000 + Number(fraction.padEnd(6,"0").slice(3,6));
}
const sameTime = (a: unknown,b: unknown) => micros(a)!==null && micros(a)===micros(b);
function asObject(x: unknown): Record<string,unknown> | null {
  return x && typeof x==="object" && !Array.isArray(x) ? x as Record<string,unknown> : null;
}
function compareRows(a: ReportBoundary,b: ReportBoundary) {
  return (micros(a.collected_at)??0)-(micros(b.collected_at)??0) || a.id.localeCompare(b.id);
}
const confirmed = new Set(["counted","reconciled","banked"]);
export function buildCashRemovalReport(collections: CashReportCollection[], boundaries: ReportBoundary[] = []) {
  const preceding = new Map<string,ReportBoundary>();
  for (const row of [...boundaries].sort(compareRows))
    for (const l of row.machine_links??[]) preceding.set(l.machine_id,row);
  const rows: CashReportRow[] = [];
  const seen = new Set<string>();
  for (const row of [...collections].sort(compareRows)) {
    if (seen.has(row.id)) throw new Error("Duplicate cash removal in report");
    seen.add(row.id);
    if (row.voided_at || row.custody_status==="voided") continue;
    if (micros(row.collected_at)===null) throw new Error("Invalid removal timestamp");
    const links = row.machine_links??[];
    const single = links.length===1 ? links[0] : null;
    const prior = single ? preceding.get(single.machine_id) : undefined;
    const currentCash = amount(row.actual_cash_collected);
    const cash = confirmed.has(row.custody_status) && row.counted_at && currentCash!==null ? currentCash : null;
    const snap = asObject(single?.expectation_metadata?.manual_vms_group_comparison);
    const names = links.map(l => related(l.machine)?.name || related(l.machine)?.machine_code || l.machine_id);
    const machine = names.join(" + ") || related(row.machine)?.name || related(row.machine)?.machine_code || "Unlinked machine";
    const machineKey = links.length>1 ? "group:"+links.map(l=>l.machine_id).sort().join(",") : single?.machine_id ?? row.machine_id ?? "unknown";
    const machineCount = single?.counted_amount_lyd==null ? cash : amount(single.counted_amount_lyd);
    const xyAmount = amount(snap?.vms_cash_lyd);
    const included = snap?.included_collection_ids;
    const quality = snap?.quality==="provisional" || snap?.quality==="owner_reported_exact_window" ? snap.quality : null;
    const validPair = cash!==null && single && prior && snap && quality && xyAmount!==null && machineCount===cash
      && (micros(prior.collected_at)??0)<(micros(row.collected_at)??0)
      && snap.source==="owner_entered_xy_vms" && snap.payment_scope==="cash_successful_only"
      && snap.start_collection_id===prior.id && snap.end_collection_id===row.id
      && sameTime(snap.start_at,prior.collected_at) && sameTime(snap.end_at,row.collected_at)
      && Array.isArray(included) && included.length===1 && included[0]===row.id
      && amount(snap.physical_cash_lyd)===cash;
    const xy = validPair ? xyAmount : null;
    const timeApproximate = Boolean(single?.expectation_metadata?.time_proxy || single?.expectation_metadata?.actual_removal_time_unknown
      || single?.expectation_metadata?.removal_time_basis==="date_only_noon_placeholder"
      || /date.only.{0,100}placeholder|noon.{0,100}placeholder|time.{0,60}proxy|exact.{0,60}time.{0,60}unknown|clock time.{0,50}not supplied/i.test(row.notes??""));
    rows.push({ id:row.id,removedAt:row.collected_at,countedAt:row.counted_at,machine,machineKey,
      operatorKey:row.operator_id??"unknown",operator:related(row.operator)?.full_name??"Not recorded",
      counter:related(row.counter)?.full_name??"Not recorded",
      cash,xy,difference:cash!==null&&xy!==null?cash-xy:null,
      status:cash===null?"uncounted":!links.length?"unlinked":links.length>1?"grouped":xy!==null?"paired":snap?"stale_xy":"missing_xy",
      quality:validPair?quality:null,startAt:prior?.collected_at??null,endAt:row.collected_at,timeApproximate });
    // Every earlier non-voided removal is a boundary, even if uncounted or unmatched.
    for (const link of links) preceding.set(link.machine_id,row);
  }
  return rows;
}
export function summarizeCashRemovalRows(rows: CashReportRow[]) {
  const s = {records:rows.length,counted:0,paired:0,provisional:0,totalCash:0,pairedCash:0,xy:0,shortages:0,overages:0,net:0,unmatchedCash:0,uncounted:0};
  for (const r of rows) {
    if (r.cash===null) { s.uncounted++; continue; }
    s.counted++;s.totalCash+=r.cash;
    if (r.xy===null || r.difference===null) {s.unmatchedCash+=r.cash;continue;}
    s.paired++;s.pairedCash+=r.cash;s.xy+=r.xy;
    if(r.quality==="provisional")s.provisional++;
    s.shortages+=Math.max(0,-r.difference);s.overages+=Math.max(0,r.difference);s.net+=r.difference;
  }
  return {...s,recovery:s.xy>0?100*s.pairedCash/s.xy:null};
}
export function groupCashRemovalRows(rows: CashReportRow[], dimension: "machine"|"operator") {
  const grouped = new Map<string,{label:string;rows:CashReportRow[]}>();
  for (const r of rows) {
    const key=dimension==="machine"?r.machineKey:r.operatorKey;
    const label=dimension==="machine"?r.machine:r.operator;
    const group=grouped.get(key)??{label,rows:[]};
    group.rows.push(r);grouped.set(key,group);
  }
  return [...grouped.entries()].map(([key,g])=>({key,label:g.label,...summarizeCashRemovalRows(g.rows)}))
    .sort((a,b)=>Math.abs(b.net)-Math.abs(a.net)||a.label.localeCompare(b.label));
}
