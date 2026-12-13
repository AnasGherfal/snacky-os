/** Operator declaration, not a measured XY recycler balance. */
export type BanknoteTopup = { amount: number; source: "none" | "collected_cash" | "other_funds" };
export function parseBanknoteTopup(value: unknown): BanknoteTopup | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const amount = v.amount, source = v.source;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0 || amount > 30) return null;
  if (amount === 0 && source === "none") return { amount, source };
  if (amount > 0 && (source === "collected_cash" || source === "other_funds")) return { amount, source };
  return null;
}
export function readBanknoteTopup(row: unknown): BanknoteTopup | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  return parseBanknoteTopup({ amount: r.notes_added, source: r.source });
}
export function sameBanknoteTopup(a: BanknoteTopup, b: BanknoteTopup) {
  return a.amount === b.amount && a.source === b.source;
}
/** Linked same-bag cash only. Review aid; never change the raw cash count. */
export function declaredSameBagCents(value: BanknoteTopup | null, linkedCollectionId: string | null, collectionId: string) {
  return value?.source === "collected_cash" && linkedCollectionId === collectionId ? value.amount * 100 : 0;
}

export type CashChangeNotes={declaredAmount:number;sameBagAmount:number;otherFundsAmount:number;unlinkedAmount:number;recordedStops:number;missingStops:number};
/** Provisional explanation only; never alter physical cash, XY sales, or Finance. */
export function cashChangeNotesComparison(counted:number|null,xy:number|null,notes:CashChangeNotes|null|undefined){
  if(counted===null||xy===null||!Number.isFinite(counted)||!Number.isFinite(xy))return null;
  const rawCents=Math.round(counted*100)-Math.round(xy*100);
  const adjustmentCents=(notes?.sameBagAmount??0)*100;
  return {rawCents,adjustmentCents,adjustedCents:rawCents+adjustmentCents};
}
