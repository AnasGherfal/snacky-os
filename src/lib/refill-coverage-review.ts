export type CoverageStock = {machine_id:string|null;product_id:string|null;slot_code:string|null;capacity:number|null;current_qty:number|null};
export type CoveragePickup = {machine_id:string;product_id:string;route_stop_id:string;picked_quantity:number|null;route?:{route_date:string}|{route_date:string}[]|null};
export type RefillCoverageReview = {machineId:string;productId:string;capacity:number;stock:number;xyNeed:number;laneCount:number;visits:number;aboveCapacityVisits:number;latestPickup:number;latestDate:string;medianPickup:number};
const units=(value:unknown)=>Math.max(0,Math.floor(Number(value)||0));
/** Pickup history is evidence for review, NOT proof of physical capacity or actual fill.
 * Use all current XY lanes (including full ones) and aggregate one pickup per stop.
 * Do not count old VMS aggregate rows as additional physical selections.
 */
export function buildRefillCoverageReviews(stock:CoverageStock[],pickups:CoveragePickup[]):RefillCoverageReview[]{
 const stockByKey=new Map<string,Map<string,CoverageStock>>();
 for(const row of stock){
  const code=String(row.slot_code??"").trim();
  if(!row.machine_id||!row.product_id||!/^\d{1,3}$/.test(code)||units(row.capacity)===0)continue;
  const key=row.machine_id+":"+row.product_id;
  const lanes=stockByKey.get(key)??new Map<string,CoverageStock>();
  lanes.set(code.padStart(3,"0"),row);stockByKey.set(key,lanes);
 }
 const history=new Map<string,Map<string,{qty:number;date:string}>>();
 for(const row of pickups){
  if(!row.machine_id||!row.product_id||!row.route_stop_id||units(row.picked_quantity)===0)continue;
  const route=Array.isArray(row.route)?row.route[0]:row.route;
  if(!route?.route_date)continue;
  const key=row.machine_id+":"+row.product_id;
  const visits=history.get(key)??new Map<string,{qty:number;date:string}>();
  const prior=visits.get(row.route_stop_id);
  visits.set(row.route_stop_id,{qty:(prior?.qty??0)+units(row.picked_quantity),date:route.route_date});history.set(key,visits);
 }
 const result:RefillCoverageReview[]=[];
 for(const [key,visits] of history){
  const lanes=[...(stockByKey.get(key)?.values()??[])];
  const capacity=lanes.reduce((sum,row)=>sum+units(row.capacity),0);
  const stock=lanes.reduce((sum,row)=>sum+units(row.current_qty),0);
  const xyNeed=lanes.reduce((sum,row)=>sum+Math.max(0,units(row.capacity)-units(row.current_qty)),0);
  const ordered=[...visits.values()].sort((a,b)=>b.date.localeCompare(a.date));
  // Require material, recurrent mismatch; an isolated extra pickup is not a reliable pattern.
  const aboveCapacityVisits=ordered.filter(row=>row.qty>capacity).length;
  if(aboveCapacityVisits<2)continue;
  const sorted=ordered.map(row=>row.qty).sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  const medianPickup=sorted.length%2?sorted[middle]:Math.round((sorted[middle-1]+sorted[middle])/2);
  const [machineId,productId]=key.split(":");
  result.push({machineId,productId,capacity,stock,xyNeed,laneCount:lanes.length,visits:ordered.length,aboveCapacityVisits,latestPickup:ordered[0].qty,latestDate:ordered[0].date,medianPickup});
 }
 return result.sort((a,b)=>b.aboveCapacityVisits-a.aboveCapacityVisits||a.machineId.localeCompare(b.machineId));
}
