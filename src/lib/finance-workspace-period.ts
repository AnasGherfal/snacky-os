/** Calendar dates in Snacky's business timezone, independent of server TZ. */
export function isBusinessDate(value: unknown): value is string {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T12:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
export function tripoliBusinessDate(now=new Date()):string{
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"Africa/Tripoli",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
  const part=(type:string)=>parts.find(p=>p.type===type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function nextBusinessDate(date:string):string{
  if(!isBusinessDate(date))throw new Error("Invalid business date.");
  const next=new Date(date+"T12:00:00Z");next.setUTCDate(next.getUTCDate()+1);
  return next.toISOString().slice(0,10);
}
export function validBusinessDateRange(start?:string,end?:string):boolean{
  return (!start||isBusinessDate(start))&&(!end||isBusinessDate(end))&&!(start&&end&&start>end);
}
export type FinancePeriodParams={period?:string;date_from?:string;date_to?:string};
export function resolveFinancePeriod(params:FinancePeriodParams,now=new Date()){
  const today=tripoliBusinessDate(now),monthStart=today.slice(0,7)+"-01";
  if(params.period==="last_month"){
    const end=new Date(monthStart+"T12:00:00Z");end.setUTCDate(0);
    const last=end.toISOString().slice(0,10);
    return {period:"last_month",label:"Last Month",suffix:"Last Month",start:last.slice(0,7)+"-01",end:last,valid:true};
  }
  if(params.period==="this_year")return {period:"this_year",label:"This Year",suffix:"This Year",start:today.slice(0,4)+"-01-01",end:today,valid:true};
  if(params.period==="custom"){
    const start=params.date_from||monthStart,end=params.date_to||today;
    return {period:"custom",label:"Custom Range",suffix:"Custom Range",start,end,valid:validBusinessDateRange(start,end)};
  }
  return {period:"this_month",label:"This Month",suffix:"This Month",start:monthStart,end:today,valid:true};
}
/** Today's end is exclusive local midnight, including all fractional seconds. */
export function cashDateBounds(start?:string,end?:string){
  if(!validBusinessDateRange(start,end))return {valid:false,from:null,toExclusive:null};
  return {valid:true,from:start?`${start}T00:00:00+02:00`:null,toExclusive:end?`${nextBusinessDate(end)}T00:00:00+02:00`:null};
}
/** Show latest business transactions, never the first rows of an ascending ledger read. */
export function recentFinanceRows<T extends {transaction_date:string;id:string;created_at?:string|null}>(rows:readonly T[],limit=10):T[]{
  return [...rows].sort((a,b)=>b.transaction_date.localeCompare(a.transaction_date)||String(b.created_at??"").localeCompare(String(a.created_at??""))||b.id.localeCompare(a.id)).slice(0,limit);
}
