// Service targets are location outcomes, not employee shift start times.
// Initial six-machine pilot; no historical disciplinary backfill.
export type ServiceTarget = { machineId:string; days:readonly number[]; deadline:string };
export const serviceTargets:readonly ServiceTarget[]=[
  {machineId:"448a321b-efb9-4463-9364-c211a5c3e9ad",days:[1,2,3,4,5],deadline:"07:00"},
  {machineId:"b1239bf8-59f0-41f2-9d99-b448340cad0b",days:[1,2,3,4,6,7],deadline:"08:30"},
  {machineId:"e750a3b2-3602-48d9-a2e0-0f2fe2a571bd",days:[1,2,3,4,6,7],deadline:"09:30"},
  {machineId:"91ddbc7e-8ea1-44c0-b0dc-82e4883a1836",days:[2,5,7],deadline:"11:00"},
  {machineId:"57b9bef8-7fe4-4620-bf48-0b08f694a998",days:[1,3,6],deadline:"11:00"},
  {machineId:"436f0318-a742-4e1e-b196-ef950efaf09f",days:[1,4],deadline:"11:00"},
];
export function tripoliClock(date:Date){
  const p=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Tripoli",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(date);
  const get=(t:string)=>p.find(x=>x.type===t)?.value??"";
  const day=get("year")+"-"+get("month")+"-"+get("day");
  return {day,time:get("hour")+":"+get("minute"),weekday:new Date(day+"T12:00:00Z").getUTCDay()||7};
}
export type RecordedVisit = {completed_at:string|null;status:string;route_id:string};
export type ScheduleStatus = "not_scheduled"|"upcoming"|"due_soon"|"deadline_passed"|"recorded_on_time"|"recorded_late";
export function scheduleStatus(target:ServiceTarget,now:Date,visits:readonly RecordedVisit[]):ScheduleStatus{
  const clock=tripoliClock(now);
  if(!target.days.includes(clock.weekday))return "not_scheduled";
  const today=visits.filter(v=>v.status==="completed"&&v.completed_at&&Number.isFinite(Date.parse(v.completed_at))&&Date.parse(v.completed_at)<=now.getTime()&&tripoliClock(new Date(v.completed_at)).day===clock.day);
  if(today.length)return today.some(v=>tripoliClock(new Date(v.completed_at!)).time<=target.deadline)?"recorded_on_time":"recorded_late";
  if(clock.time>target.deadline)return "deadline_passed";
  const minutes=(v:string)=>Number(v.slice(0,2))*60+Number(v.slice(3));
  return minutes(target.deadline)-minutes(clock.time)<=60?"due_soon":"upcoming";
}
export function stockReview(observation:{priority:string;oldest_at:string|null;unknown_lanes:number;unmapped_lanes:number}|undefined,now:Date){
  const t=observation?.oldest_at?Date.parse(observation.oldest_at):NaN;
  if(!observation||!Number.isFinite(t)||now.getTime()-t>2*60*60*1000||t>now.getTime())return "verify";
  if(["immediate","urgent","today"].includes(observation.priority))return observation.priority;
  if(observation.unknown_lanes>0||observation.unmapped_lanes>0)return "verify";
  return ["healthy","monitor"].includes(observation.priority)?observation.priority:"verify";
}

// Alerts describe service obligations, never an automatic disciplinary finding.
export function serviceAlertKinds(schedule:ScheduleStatus|null,stock:string,hasBackup:boolean){
  const kinds:string[]=[];
  if(schedule==="due_soon")kinds.push("service_due_soon");
  if(schedule==="deadline_passed")kinds.push("service_deadline_review");
  if(["immediate","urgent","today"].includes(stock))kinds.push("service_stock_"+stock);
  if(!hasBackup&&kinds.length)kinds.push("service_coverage_gap");
  return kinds;
}
