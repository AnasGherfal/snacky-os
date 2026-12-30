// Pure, conservative candidate selection for the first autopilot pilot.
// This does not create routes or promise vehicle capacity.
export type AutoRefillCandidate = {
  machineId: string;
  name: string;
  status: string | null;
  online: string | null;
  openDays: number[] | null;
  siteType?: string | null;
  openingNotes?: string | null;
  urgency: string;
  actionDate: string;
  snapshotAt: string | null;
  stockPercent: number | null;
  lastCompletedAt: string | null;
  blocked: boolean;
  commercial?: { dailyUnits: number; dailyGrossProfit: number; grossProfitAtRisk: number };
  visitNeed?: {expectedShortfallUnits:number; hasDemandEvidence:boolean; criticalStock:boolean};
};

// Existing machine policy notes are also the calendar's storage; no migration.
// A dated record is a staff confirmation, not an inference from XY online status.
// @closed YYYY-MM-DD [.. YYYY-MM-DD] blocks the entire inclusive range.
// @open YYYY-MM-DD [.. YYYY-MM-DD] confirms a date or regular operating days in a range.
// @weekly-confirmed records an owner/staff-confirmed recurring schedule.
// @verify requires dated confirmation even with a confirmed weekly schedule.
// @time-restricted ISO_WEEKDAY HH:MM prevents untimed planning on a partial day.
export function siteOpeningDecision(row: Pick<AutoRefillCandidate,"openDays"|"siteType"|"openingNotes">, routeDate:string) {
  const validDate=(date:string)=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
    const time=Date.parse(date+"T12:00:00Z");
    return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===date;
  };
  if(!validDate(routeDate))return {eligible:false,reason:"Invalid service date",basis:"unknown"};
  const day=new Date(routeDate+"T12:00:00Z").getUTCDay()||7;
  const weekly=Boolean(row.openDays?.includes(day));
  let confirmed=false, closed=false, weeklyConfirmed=false, forceVerification=false, restrictedTime:string|null=null;
  const educationSite=/school|university|college|education/i.test(row.siteType??"");
  for(const raw of (row.openingNotes??"").split(/\r?\n/)){
    const line=raw.trim();
    if(/^@weekly-confirmed$/i.test(line)){weeklyConfirmed=true;continue;}
    if(/^@verify$/i.test(line)){forceVerification=true;continue;}
    if(/^@time-restricted\b/i.test(line)){
      const restriction=/^@time-restricted\s+([1-7])\s+((?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(line);
      if(!restriction)return {eligible:false,reason:"Invalid partial-day access rule: review machine calendar",basis:"unknown"};
      if(Number(restriction[1])===day)restrictedTime=restriction[2];
      continue;
    }
    if(!/^@(open|closed|verify)\b/i.test(line))continue;
    const match=/^@(open|closed)\s+(\d{4}-\d{2}-\d{2})(?:\s*\.\.\s*(\d{4}-\d{2}-\d{2}))?$/i.exec(line);
    if(!match||!validDate(match[2])||(match[3]&&(!validDate(match[3])||match[3]<match[2])))return {eligible:false,reason:"Invalid dated opening rule: review machine calendar",basis:"unknown"};
    if(routeDate<match[2]||routeDate>(match[3]??match[2]))continue;
    if(match[1].toLowerCase()==="closed")closed=true;
    else if(!match[3]||weekly)confirmed=true;
  }
  if(closed)return {eligible:false,reason:"Site closed on selected date",basis:"confirmed_closed"};
  if(restrictedTime)return {eligible:false,reason:"Partial-day access: opens at "+restrictedTime+" Tripoli time; manual time-specific visit required",basis:"time_restricted"};
  if(confirmed)return {eligible:true,reason:null,basis:"confirmed_open"};
  if(!weekly)return {eligible:false,reason:"Not scheduled to open",basis:"weekly_closed"};
  if(forceVerification||(educationSite&&!weeklyConfirmed))return {eligible:false,reason:"Site opening unconfirmed for selected date; confirm access or academic calendar",basis:"unknown"};
  if(weeklyConfirmed)return {eligible:true,reason:null,basis:"confirmed_weekly"};
  return {eligible:true,reason:null,basis:"weekly_schedule"};
}

// A normal refill visit should protect a meaningful share of normal sales.
// Initial forecast heuristic, not a measured transport/labor cost or a route cap.
// Unit exposure also protects important low-margin products, especially water.
// Critical total stock always bypasses this deferral rule.
export function materialVisitBenefit(row: AutoRefillCandidate) {
  const need=row.visitNeed, sales=row.commercial;
  if(!need||need.criticalStock||!need.hasDemandEvidence||!sales)return true;
  const share=0.10;
  if(sales.dailyUnits<=0&&sales.dailyGrossProfit<=0)return true;
  return (sales.dailyUnits>0&&need.expectedShortfallUnits>=sales.dailyUnits*share)
    || (sales.dailyGrossProfit>0&&sales.grossProfitAtRisk>=sales.dailyGrossProfit*share);
}

export function selectAutoRefillMachines(rows: AutoRefillCandidate[], routeDate: string, nowMs: number, maxStops: number|null = 6) {
  const urgencyRank: Record<string, number> = { fill_now: 3, fill_today: 2, fill_next_open: 1 };
  const excluded: { machineId: string; name: string; reason: string }[] = [];
  // Connectivity is a diagnostic, not evidence of closure or stock need.
  // An offline machine can have a recent verified XY snapshot and be refillable.
  const eligible = rows.filter(row => {
    const age = nowMs - Date.parse(row.snapshotAt ?? "");
    const opening = siteOpeningDecision(row,routeDate);
    const reason = row.status !== "active" ? "Inactive machine"
      : row.blocked ? "Already assigned or completed on the requested date"
      : !opening.eligible ? opening.reason ?? "Site opening unconfirmed"
      : row.actionDate > routeDate || !urgencyRank[row.urgency] ? "Not due yet"
      : row.visitNeed && !row.visitNeed.criticalStock && row.visitNeed.expectedShortfallUnits<1 && row.visitNeed.hasDemandEvidence ? "Can wait: no material predicted product shortage before next service"
      : row.visitNeed && !row.visitNeed.criticalStock && !row.visitNeed.hasDemandEvidence && row.urgency!=="fill_now" ? "Insufficient demand evidence; monitor instead of an automatic visit"
      : !materialVisitBenefit(row) ? "Can wait: predicted shortage is small relative to normal daily sales; reassess next planning cycle"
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
  // Null selects every independently worthwhile visit, not an arbitrary quota.
  // Retain explicit limits only for legacy callers; automatic preview passes null.
  const selected = maxStops===null ? eligible : eligible.slice(0, Math.max(1, Math.min(25, Math.floor(maxStops) || 6)));
  for (const row of eligible.slice(selected.length)) excluded.push({ machineId: row.machineId, name: row.name, reason: "Deferred: configured preview stop limit" });
  return { machineIds: selected.map(row=>row.machineId), excluded, commercialAvailable,
    ranking: eligible.map(row=>({machineId:row.machineId,name:row.name,score:commercialAvailable?score(row):null,openingBasis:siteOpeningDecision(row,routeDate).basis,connectivity:row.online==="1"?"online":row.online==="0"?"offline":"unknown",commercial:row.commercial??null})) };
}

// Estimate the selling exposure if we defer service until the next accessible
// date. The 25% operating-day buffer covers demand uncertainty and next pickup.
// Closed education sites are assumed not to sell during full closure days;
// other sites may keep selling even if refill access is restricted.
export function sellingExposure(row:Pick<AutoRefillCandidate,"openDays"|"siteType"|"openingNotes">,serviceDate:string,now:Date){
  const start=Date.parse(serviceDate+"T12:00:00Z");
  const education=/school|university|college|education/i.test(row.siteType??"");
  const dayCount=new Set(row.openDays??[]).size;
  const scale=education&&dayCount>0?7/dayCount:1;
  let wait=1;
  for(;wait<14;wait++){
    const day=new Date(start+wait*86400000).toISOString().slice(0,10);
    if(siteOpeningDecision(row,day).eligible)break;
  }
  const local=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Tripoli",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const part=(type:string)=>local.find(x=>x.type===type)?.value??"";
  const today=part("year")+"-"+part("month")+"-"+part("day");
  const remaining=today<serviceDate && (!education||siteOpeningDecision(row,today).eligible)?Math.max(0,1-(Number(part("hour"))+Number(part("minute"))/60)/24):0;
  return (education?1.25:wait+0.25)*scale+remaining*scale;
}
