import type { AssortmentLane, AssortmentCandidate, AssortmentOpportunity } from "./assortment-opportunities";
import type { DemandHistoryRow } from "./demand-refill-targets";

type ProductEconomics = { dailyUnits:number; dailyProfit:number; reportDays:number };
export type MerchandisingReview = {
  machineId:string; machineName:string; slotCode:string;
  fromProductName:string; toProductName:string; currentQty:number;
  quantity:number; kind:"expand_seller"|"return_product"; reason:string;
  laneCapacity:number; currentProductCapacity:number; proposedProductCapacity:number; forecastTarget:number;
};

// Monthly reports do not measure in-stock exposure per lane. These are
// calendar-day estimates, not proven slow sellers or incremental profit.
export function buildProductEconomics(rows:DemandHistoryRow[],currentMonth:string):Map<string,ProductEconomics>{
  const groups=new Map<string,Map<string,{units:number;profit:number;days:number}>>();
  for(const row of rows){
    if(!Number.isFinite(row.days)||row.days<1||row.days>31||!Number.isFinite(row.units)||row.units<0||!Number.isFinite(row.profit))continue;
    const key=`${row.machineId}:${row.productId}`;
    const months=groups.get(key)??new Map<string,{units:number;profit:number;days:number}>();
    const old=months.get(row.month);
    months.set(row.month,{units:(old?.units??0)+row.units,profit:(old?.profit??0)+row.profit,days:Math.max(old?.days??0,row.days)});
    groups.set(key,months);
  }
  const result=new Map<string,ProductEconomics>();
  for(const [key,months] of groups){
    let days=0,units=0,profit=0,weights=0;
    for(const [month,row] of months){
      const w=month===currentMonth?0.6:0.4;
      days+=row.days;units+=row.units/row.days*w;profit+=row.profit/row.days*w;weights+=w;
    }
    if(days>=14&&weights>0&&units>0)result.set(key,{dailyUnits:units/weights,dailyProfit:profit/weights,reportDays:days});
  }
  return result;
}

// Expand only if a real additional lane is justified: a forecast shortfall must
// occupy at least half of its capacity, not merely one or two extra units.
export function justifiesExtraLane(currentCapacity:number,forecastTarget:number,laneCapacity:number){
  if(!Number.isFinite(currentCapacity)||!Number.isFinite(forecastTarget)||!Number.isFinite(laneCapacity)||laneCapacity<=0)return false;
  const shortfall=forecastTarget-currentCapacity;
  return shortfall>=Math.max(2,Math.ceil(laneCapacity/2));
}

// Advisory only: no stock reservations, no price changes, no actual lane edits.
// Protect the source SKU's remaining capacity even across multiple suggestions.
export function reviewLaneMix(lanes:AssortmentLane[],candidates:AssortmentCandidate[],economics:Map<string,ProductEconomics>,serviceIntervals:Map<string,number>,automaticChanges:AssortmentOpportunity[]):MerchandisingReview[]{
  const laneKey=(m:string,s:string)=>m+":"+s;
  const skuKey=(m:string,p:string)=>m+":"+p;
  const byLane=new Map(lanes.map(l=>[laneKey(l.machineId,l.slotCode),l]));
  const capacity=new Map<string,number>();
  for(const l of byLane.values()){
    const key=skuKey(l.machineId,l.productId);
    capacity.set(key,(capacity.get(key)??0)+l.capacity);
  }
  const usedLanes=new Set<string>(),usedProducts=new Set<string>();
  const remaining=new Map(capacity);
  for(const o of automaticChanges.filter(o=>o.mode==="empty_lane")){
    const key=laneKey(o.machineId,o.slotCode),l=byLane.get(key);
    usedLanes.add(key);usedProducts.add(skuKey(o.machineId,o.toProductId));
    if(l){const sku=skuKey(l.machineId,l.productId);remaining.set(sku,(remaining.get(sku)??0)-l.capacity);}
  }
  const scored:Array<MerchandisingReview&{score:number;sourceKey:string;targetKey:string;sourceCapacity:number;protectedTarget:number}>=[];
  for(const c of candidates){
    const key=laneKey(c.machineId,c.slotCode),l=byLane.get(key);
    if(!l||usedLanes.has(key)||l.productId===c.productId||(!c.explicitAllowed&&c.observations<=0)||l.capacity<=0)continue;
    const laneCapacity=c.verifiedCapacity??l.capacity;
    if(!Number.isInteger(laneCapacity)||laneCapacity<=0||c.available<laneCapacity)continue;
    const sourceKey=skuKey(l.machineId,l.productId),targetKey=skuKey(l.machineId,c.productId);
    const source=economics.get(sourceKey),target=economics.get(targetKey);
    if(!source||!target||target.dailyProfit<=0||l.productLaneCount<2||l.protectedTarget===null)continue;
    const protectedTarget=Math.max(1,l.protectedTarget);
    if((remaining.get(sourceKey)??0)-l.capacity<protectedTarget)continue;
    const targetCapacity=capacity.get(targetKey)??0;
    const interval=Math.max(1,Math.min(14,serviceIntervals.get(l.machineId)??3));
    const desired=Math.ceil(target.dailyUnits*(interval+1)*1.25);
    const sourceProfitPerLane=Math.max(0,source.dailyProfit)/l.productLaneCount;
    const shortfall=desired-targetCapacity;
    const expansion=targetCapacity>0&&justifiesExtraLane(targetCapacity,desired,laneCapacity);
    const returning=targetCapacity===0&&target.dailyProfit>=Math.max(0.5,sourceProfitPerLane*1.5);
    if(!expansion&&!returning)continue;
    // A merchandising change allocates a whole lane, unlike a regular top-up.
    const quantity=laneCapacity;
    const kind=expansion?"expand_seller":"return_product";
    scored.push({machineId:l.machineId,machineName:l.machineName,slotCode:l.slotCode,fromProductName:l.productName,toProductName:c.productName,currentQty:l.currentQty,quantity,kind,
      laneCapacity,currentProductCapacity:targetCapacity,proposedProductCapacity:targetCapacity+laneCapacity,forecastTarget:desired,
      reason:expansion?"Historical demand suggests additional capacity may prevent stockouts. Other lanes retain the current product's buffered demand coverage. Review physical fit, stock and price before changing.":"Previously sold product has a stronger recorded gross-profit signal than the current product's average per configured lane. Other lanes retain buffered coverage. This is a review hypothesis, not a proven profit increase.",
      score:expansion?Math.min(laneCapacity,shortfall)*target.dailyProfit/Math.max(1,target.dailyUnits)*Math.min(1,shortfall/laneCapacity):target.dailyProfit-sourceProfitPerLane,
      sourceKey,targetKey,sourceCapacity:l.capacity,protectedTarget});
  }
  scored.sort((a,b)=>b.score-a.score||a.machineId.localeCompare(b.machineId)||a.slotCode.localeCompare(b.slotCode));
  const countByMachine=new Map<string,number>(),result:MerchandisingReview[]=[];
  for(const {score,sourceKey,targetKey,sourceCapacity,protectedTarget,...review} of scored){
    const key=laneKey(review.machineId,review.slotCode);
    if(usedLanes.has(key)||usedProducts.has(targetKey)||(countByMachine.get(review.machineId)??0)>=2||(remaining.get(sourceKey)??0)-sourceCapacity<protectedTarget)continue;
    remaining.set(sourceKey,(remaining.get(sourceKey)??0)-sourceCapacity);
    usedLanes.add(key);usedProducts.add(targetKey);countByMachine.set(review.machineId,(countByMachine.get(review.machineId)??0)+1);
    result.push(review);
  }
  return result;
}
