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
  commercial?: { dailyUnits: number; dailyGrossProfit: number; grossProfitAtRisk: number };
};

export function selectAutoRefillMachines(rows: AutoRefillCandidate[], routeDate: string, nowMs: number, maxStops = 6) {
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
  const maxRisk = Math.max(1,...eligible.map(r=>r.commercial?.grossProfitAtRisk??0));
  const maxGross = Math.max(1,...eligible.map(r=>r.commercial?.dailyGrossProfit??0));
  const maxUnits = Math.max(1,...eligible.map(r=>r.commercial?.dailyUnits??0));
  const commercialAvailable = eligible.some(r=>(r.commercial?.dailyUnits??0)>0);
  const score = (r: AutoRefillCandidate) => {
    const age = Math.max(0,Math.min(7,(nowMs-completion(r.lastCompletedAt))/86400000));
    const gap = Math.max(0,Math.min(1,1-(r.stockPercent??100)/100));
    return 35*(r.commercial?.grossProfitAtRisk??0)/maxRisk
      +25*(r.commercial?.dailyGrossProfit??0)/maxGross
      +20*(r.commercial?.dailyUnits??0)/maxUnits
      +10*gap+5*urgencyRank[r.urgency]/3+5*age/7;
  };
  eligible.sort((a,b) => (commercialAvailable ? score(b)-score(a) : 0)
    || urgencyRank[b.urgency] - urgencyRank[a.urgency]
    || completion(a.lastCompletedAt) - completion(b.lastCompletedAt)
    || (a.stockPercent ?? 100) - (b.stockPercent ?? 100)
    || a.machineId.localeCompare(b.machineId));
  // Preview only: respect the configured limit until vehicle/work-hour capacity is verified.
  const selected = eligible.slice(0, Math.max(1, Math.min(25, Math.floor(maxStops) || 6)));
  for (const row of eligible.slice(selected.length)) excluded.push({ machineId: row.machineId, name: row.name, reason: "Deferred: configured preview stop limit" });
  return { machineIds: selected.map(row=>row.machineId), excluded, commercialAvailable,
    ranking: eligible.map(row=>({machineId:row.machineId,name:row.name,score:commercialAvailable?score(row):null,commercial:row.commercial??null})) };
}
