// Pure, conservative candidate selection for the first autopilot pilot.
// This does not create routes or promise vehicle capacity.
export type AutoRefillCandidate = {
  machineId: string;
  name: string;
  status: string | null;
  online: string | null;
  openDays: number[] | null;
  urgency: string;
  actionDate: string;
  snapshotAt: string | null;
  stockPercent: number | null;
  lastCompletedAt: string | null;
  blocked: boolean;
};

export function selectAutoRefillMachines(rows: AutoRefillCandidate[], routeDate: string, nowMs: number, maxStops = 3) {
  const day = new Date(routeDate + "T12:00:00Z").getUTCDay() || 7;
  const urgencyRank: Record<string, number> = { fill_now: 3, fill_today: 2, fill_next_open: 1 };
  const excluded: { machineId: string; name: string; reason: string }[] = [];
  const eligible = rows.filter(row => {
    const age = nowMs - Date.parse(row.snapshotAt ?? "");
    const reason = row.status !== "active" ? "Inactive machine"
      : row.online !== "1" ? "Offline or unknown: requires manual review"
      : row.blocked ? "Already assigned or completed on the requested date"
      : !row.openDays?.includes(day) ? "Not scheduled to open"
      : row.actionDate > routeDate || !urgencyRank[row.urgency] ? "Not due yet"
      : !Number.isFinite(age) || age < -60000 || age > 2 * 60 * 60 * 1000 ? "XY snapshot missing or older than two hours"
      : null;
    if (reason) excluded.push({ machineId: row.machineId, name: row.name, reason });
    return !reason;
  });
  const completion = (v: string | null) => Date.parse(v ?? "") || 0;
  eligible.sort((a,b) => urgencyRank[b.urgency] - urgencyRank[a.urgency]
    || completion(a.lastCompletedAt) - completion(b.lastCompletedAt)
    || (a.stockPercent ?? 100) - (b.stockPercent ?? 100)
    || a.machineId.localeCompare(b.machineId));
  const selected = eligible.slice(0, Math.max(1, Math.min(3, Math.floor(maxStops) || 3)));
  for (const row of eligible.slice(selected.length)) excluded.push({ machineId: row.machineId, name: row.name, reason: "Deferred: pilot stop limit" });
  return { machineIds: selected.map(row=>row.machineId), excluded };
}
