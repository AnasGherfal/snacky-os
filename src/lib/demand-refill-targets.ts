// Demand targets for the automatic preview only. Manual planning stays unchanged.
export type DemandHistoryRow = {machineId:string;productId:string;month:string;days:number;units:number;profit:number};
export type DemandLane = {key:string;current:number;capacity:number};
const whole = (n:number) => Number.isFinite(n) ? Math.max(0,Math.floor(n)) : 0;

// A missing product/month is not proof of zero demand. Require at least 14 days
// of report history for that SKU and weight available months independently.
export function historicalProductRates(rows:DemandHistoryRow[],currentMonth:string):Map<string,number>{
  const groups=new Map<string,Map<string,{units:number;days:number}>>();
  for(const row of rows){
    if(!Number.isFinite(row.days)||row.days<1||row.days>31||!Number.isFinite(row.units)||row.units<0)continue;
    const key=`${row.machineId}:${row.productId}`;
    const months=groups.get(key)??new Map<string,{units:number;days:number}>();
    const old=months.get(row.month);
    months.set(row.month,{units:(old?.units??0)+row.units,days:Math.max(old?.days??0,row.days)});
    groups.set(key,months);
  }
  const rates=new Map<string,number>();
  for(const [key,months] of groups){
    let days=0,rate=0,weights=0;
    for(const [month,row] of months){
      const weight=month===currentMonth?0.6:0.4;
      days+=row.days;rate+=weight*row.units/row.days;weights+=weight;
    }
    if(days>=14&&weights>0&&rate>0)rates.set(key,rate/weights);
  }
  return rates;
}

// Budget a SKU once across all its verified physical lanes. A safety day and
// 25% demand buffer protect against variance and missed visits. Never remove
// existing stock. Give each empty lane one unit when feasible, then distribute
// the remaining target to the emptiest lanes. Unknown demand = full refill.
export function demandRefillTargets(lanes:DemandLane[],dailyRate:number|undefined,intervalDays:number){
  const ordered=lanes.map(l=>({key:l.key,current:whole(l.current),capacity:whole(l.capacity)}))
    .filter(l=>l.capacity>0).sort((a,b)=>a.current-b.current||a.key.localeCompare(b.key,undefined,{numeric:true}));
  const totalCurrent=ordered.reduce((sum,l)=>sum+l.current,0);
  const totalCapacity=ordered.reduce((sum,l)=>sum+l.capacity,0);
  const fullNeed=ordered.reduce((sum,l)=>sum+Math.max(0,l.capacity-l.current),0);
  const empty=ordered.filter(l=>l.current===0);
  const known=typeof dailyRate==="number"&&Number.isFinite(dailyRate)&&dailyRate>0;
  const interval=Math.max(1,Math.min(14,Number.isFinite(intervalDays)?intervalDays:3));
  const target=known?Math.min(totalCapacity,Math.ceil(dailyRate*(interval+1)*1.25)):totalCapacity;
  const budget=known?Math.min(fullNeed,Math.max(empty.length,target-totalCurrent,0)):fullNeed;
  const take=new Map(ordered.map(l=>[l.key,0]));
  let remaining=budget;
  for(const lane of empty){if(remaining<=0)break;take.set(lane.key,1);remaining--;}
  for(const lane of ordered){
    const added=take.get(lane.key)??0;
    const next=Math.min(remaining,Math.max(0,lane.capacity-lane.current-added));
    take.set(lane.key,added+next);remaining-=next;
    if(remaining<=0)break;
  }
  return {take,target,budget,fullNeed,known};
}
