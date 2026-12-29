// Warehouse-backed reintroduction suggestions. This does not allocate stock
// or authorize a lane change: the route planner must still validate both.
export type AssortmentLane = {
  machineId:string; machineName:string; slotCode:string; productId:string;
  productName:string; currentQty:number; capacity:number; productLaneCount:number;
  originalAvailable:number; remainingCapacity:number; protectedTarget:number|null;
};
export type AssortmentCandidate = {
  machineId:string; slotCode:string; productId:string; productName:string;
  available:number; observations:number; explicitAllowed:boolean; localDailyRate:number;
  verifiedCapacity?:number;
};
export type AssortmentOpportunity = {
  machineId:string; machineName:string; slotCode:string; fromProductId:string;
  fromProductName:string; toProductId:string; toProductName:string;
  currentQty:number; quantity:number; mode:"empty_lane"|"owner_review";
  reason:string;
};
export function findAssortmentOpportunities(lanes:AssortmentLane[], candidates:AssortmentCandidate[]){
  const configured=new Set(lanes.map(l=>l.machineId+":"+l.productId));
  const byLane=new Map(lanes.map(l=>[l.machineId+":"+l.slotCode,l]));
  const opportunities: Array<AssortmentOpportunity & {score:number}>=[];
  for(const c of candidates){
    const l=byLane.get(c.machineId+":"+c.slotCode);
    if(!l||c.productId===l.productId||configured.has(c.machineId+":"+c.productId)||c.available<=0||l.capacity<=0)continue;
    if(!c.explicitAllowed&&c.observations<=0)continue;
    // Keep the existing SKU if this is its only lane and it is available.
    const spare=l.productLaneCount>1&&(l.protectedTarget!==null&&l.remainingCapacity>=l.protectedTarget);
    const unavailable=l.originalAvailable<=0;
    const capacity=c.verifiedCapacity??l.capacity;
    if(!Number.isInteger(capacity)||capacity<=0)continue;
    const capacityChanged=capacity!==l.capacity;
    // A different SKU-specific capacity needs physical/XY review before pickup.
    const mode=l.currentQty===0&&(spare||unavailable)&&!capacityChanged?"empty_lane":"owner_review";
    if(mode==="owner_review"&&!spare&&!unavailable&&l.productLaneCount<2)continue;
    // Known sellers deserve a complete lane when stock permits. Unknown sellers
    // may use a deliberate trial; shortages may prevent a full lane.
    const quantity=Math.min(capacity,Math.floor(c.available),c.localDailyRate>0?capacity:3);
    if(quantity<=0)continue;
    opportunities.push({
      machineId:l.machineId,machineName:l.machineName,slotCode:l.slotCode,
      fromProductId:l.productId,fromProductName:l.productName,toProductId:c.productId,toProductName:c.productName,
      currentQty:l.currentQty,quantity,mode,
      reason:mode==="empty_lane"?(unavailable?"Current SKU unavailable; returning compatible product is in storage.":"Returning compatible product; other lanes retain the current SKU's demand coverage."):capacityChanged?"Product-specific lane capacity differs from the existing XY capacity; confirm the configuration before changing.":"Available product previously fitted here or explicitly approved; review assortment before changing existing stock.",
      score:(mode==="empty_lane"?10000:0)+(unavailable?1000:0)+(spare?500:0)+Math.min(100,c.observations)*2+Math.min(100,c.localDailyRate)*5-l.currentQty
    });
  }
  opportunities.sort((a,b)=>b.score-a.score||a.machineId.localeCompare(b.machineId)||a.slotCode.localeCompare(b.slotCode)||a.toProductId.localeCompare(b.toProductId));
  const usedLanes=new Set<string>(),usedProducts=new Set<string>();
  const removedCapacity=new Map<string,number>();
  const result:AssortmentOpportunity[]=[];
  for(const {score,...o} of opportunities){
    const lane=o.machineId+":"+o.slotCode,product=o.machineId+":"+o.toProductId;
    if(usedLanes.has(lane)||usedProducts.has(product))continue;
    const source=byLane.get(lane)!;
    const sourceKey=o.machineId+":"+source.productId;
    const alreadyRemoved=removedCapacity.get(sourceKey)??0;
    if(o.mode==="empty_lane"&&source.originalAvailable>0){
      if(source.protectedTarget===null||source.remainingCapacity-alreadyRemoved<source.protectedTarget)continue;
      removedCapacity.set(sourceKey,alreadyRemoved+source.capacity);
    }
    usedLanes.add(lane);usedProducts.add(product);result.push(o);
  }
  return result;
}
