/** Compare the machine's current programmed selections, never the old route allocation.
 * A review is a physical attestation plus a fresh XY readback, not a sales or inventory adjustment. */
export type FinalXySelection = {slotCode:string;vmsProductId:string|null;currentQty:number;capacity:number;priceLyd:number|null};
export type FinalXyReviewDecision = {kind:"readback";selections:FinalXySelection[]} | {kind:"exception";reason:string};
const clean=(v:unknown)=>String(v??"").trim();
function integer(v:unknown):v is number{return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;}
/** XY can report unused motor channels as unassigned 255/255 stock.
 * Exclude only that sentinel on an unconfigured channel, never an expected
 * physical selection or an ordinary positive quantity with missing identity.
 * Without a known machine layout, fail closed rather than guessing. */
export function normalizeFinalXySelections(input:unknown, expectedCodes?:readonly string[]){
 const expected=new Set((expectedCodes??[]).map(code=>clean(code).padStart(3,"0")));
 const problems:string[]=[];const rows:FinalXySelection[]=[];const seen=new Set<string>();
 if(!Array.isArray(input)||!input.length||input.length>120)return {rows,problems:["No reliable machine selections received."]};
 for(const value of input){
  if(!value||typeof value!=="object"){problems.push("Invalid selection.");continue;}
  const row=value as Record<string,unknown>;const code=clean(row.slotCode);
  if(!/^\d{1,3}$/.test(code)||Number(code)<1||Number(code)>60){problems.push("Invalid physical selection "+code);continue;}
  const slotCode=code.padStart(3,"0");if(seen.has(slotCode)){problems.push("Duplicate selection "+slotCode);continue;}seen.add(slotCode);
  const raw=clean(row.vmsProductId),vmsProductId=raw&&!/^(?:0+|null|undefined)$/i.test(raw)?raw:null;
  const qty=row.currentQty,capacity=row.capacity,price=row.priceLyd;
  if(expected.size>0&&!expected.has(slotCode)&&vmsProductId===null&&qty===255&&capacity===255)continue;
  if(!integer(qty)||!integer(capacity)||capacity<=0||qty>capacity){problems.push("Unreliable quantity or capacity: "+slotCode);continue;}
  if(vmsProductId===null&&qty!==0){problems.push("Stock without product identity: "+slotCode);continue;}
  if(vmsProductId!==null&&(typeof price!=="number"||!Number.isFinite(price)||price<=0)){problems.push("Unreliable selling price: "+slotCode);continue;}
  rows.push({slotCode,vmsProductId,currentQty:qty,capacity,priceLyd:typeof price==="number"&&Number.isFinite(price)?price:null});
 }
 return {rows:rows.sort((a,b)=>a.slotCode.localeCompare(b.slotCode)),problems};
}
/** Authoritative server-side final review scope. Explicitly recorded absent lanes
 * may be ignored only while XY reports no assigned product. New assignments on
 * those codes are contradictions, not silently discarded. Expected codes come
 * from this machine's latest configured XY snapshot, never a phone's layout.
 */
// Owner/operator-recorded absent channels, with an unchanged assigned signature
// verified across the October–December XY snapshots for Elite Future School.
// Never treat a different SKU, quantity, capacity or price as this known ghost.
const knownGhostSignatures: Record<string,Record<string,string>> = {
 "448a321b-efb9-4463-9364-c211a5c3e9ad":{
  "002":"0096|7|7|5","036":"0200|8|8|3","038":"0200|8|8|3","040":"0185|8|8|3",
 },
};
export function prepareFinalXyReadback(live:unknown, configured:readonly string[], hidden:readonly string[], machineId?:string){
 const code=(value:unknown)=>{const raw=clean(value);return /^\d{1,4}$/.test(raw)&&Number(raw)>0&&Number(raw)<=60?String(Number(raw)).padStart(3,"0"):null;};
 const absent=new Set(hidden.map(code).filter((v):v is string=>v!==null));
 const expectedCodes=[...new Set(configured.map(code).filter((v):v is string=>v!==null&&!absent.has(v)))].sort();
 const known=new Set(expectedCodes);
 const conflicts:string[]=[];
 const ignoredCodes:string[]=[];
 const filtered=Array.isArray(live)?live.filter(value=>{
  if(!value||typeof value!=="object")return true;
  const row=value as Record<string,unknown>,slotCode=code(row.slotCode),raw=clean(row.vmsProductId);
  if(!slotCode)return true;
  const assigned=Boolean(raw&&!/^(?:0+|null|undefined)$/i.test(raw));
  if(absent.has(slotCode)){
   if(assigned){
    const signature=[raw,row.currentQty,row.capacity,row.priceLyd].join("|");
    if(machineId&&knownGhostSignatures[machineId]?.[slotCode]===signature){ignoredCodes.push(slotCode);return false;}
    conflicts.push("Previously absent selection now assigned: "+slotCode);return false;
   }
   ignoredCodes.push(slotCode);return false;
  }
  // Raw XY unassigned channels are not configured products. Use the same
  // vendor classification as the stock importer, not a guessed qty/capacity.
  // Only outside this machine's known configured layout; assigned products,
  // ambiguous rows and configured lanes remain subject to verification.
  if(known.size>0&&!known.has(slotCode)&&!assigned&&(row.vendorUnassigned===true||(row.currentQty===255&&row.capacity===255))){
   ignoredCodes.push(slotCode);return false;
  }
  return true;
 }):live;
 const normalized=normalizeFinalXySelections(filtered);
 // A configured lane must still have a real product even if XY returns zero stock.
 for(const row of normalized.rows)if(known.has(row.slotCode)&&row.vmsProductId===null)conflicts.push("Configured selection has no product identity: "+row.slotCode);
 const seen=new Set(normalized.rows.map(row=>row.slotCode));
 const missing=expectedCodes.filter(v=>!seen.has(v)).map(v=>"Missing configured selection "+v);
 return {rows:normalized.rows,expectedCodes,ignoredCodes:[...new Set(ignoredCodes)].sort(),problems:[...conflicts,...normalized.problems,...missing]};
}

export function compareFinalXyReadback(review:unknown,live:unknown,expectedCodes:readonly string[]=[]){
 const a=normalizeFinalXySelections(review),b=normalizeFinalXySelections(live,expectedCodes);
 const problems=[...a.problems,...b.problems];const liveByCode=new Map(b.rows.map(row=>[row.slotCode,row]));const reviewedByCode=new Map(a.rows.map(row=>[row.slotCode,row]));
 for(const code of expectedCodes){if(!liveByCode.has(code.padStart(3,"0")))problems.push("Missing configured selection "+code);}
 for(const row of a.rows){
  const current=liveByCode.get(row.slotCode);
  if(!current||current.vmsProductId!==row.vmsProductId||current.currentQty!==row.currentQty||current.capacity!==row.capacity||current.priceLyd!==row.priceLyd)problems.push("Selection changed: "+row.slotCode);
 }
 for(const row of b.rows)if(!reviewedByCode.has(row.slotCode))problems.push("Unreviewed selection "+row.slotCode);
 return {verified:a.rows.length>0&&b.rows.length>0&&problems.length===0,rows:b.rows,problems};
}

/** A conservative stock-risk check, never an inventory deduction or a guessed lane allocation.
 * Sales/removals may explain a shortfall; these require a documented exception.
 */
export function findFilledProductShortfalls(
 filled:readonly {productId:string;quantity:number}[],
 selections:readonly {productId:string|null;currentQty:number}[],
 observedPeaks:Readonly<Record<string,number>>={},
){
 const added=new Map<string,number>(),live=new Map<string,number>();
 for(const row of filled)if(row.productId&&integer(row.quantity)&&row.quantity>0)added.set(row.productId,(added.get(row.productId)??0)+row.quantity);
 for(const row of selections)if(row.productId&&integer(row.currentQty))live.set(row.productId,(live.get(row.productId)??0)+row.currentQty);
 return [...added].flatMap(([productId,filledQty])=>{
  const finalQty=live.get(productId)??0;
  const peak=observedPeaks[productId];
  // A verified in-visit stock peak may explain subsequent depletion, but a
  // missing SKU or completely empty product still requires a physical recheck.
  const supportedQty=finalQty>0&&integer(peak)?Math.max(finalQty,peak):finalQty;
  return supportedQty<filledQty?[{productId,filledQty,finalQty}]:[];
 });
}

/** Use only coherent snapshots captured after arrival for the current SKU/lane
 * assignments. Never combine peaks from different times, credit ghost channels,
 * or claim a stock decrease is a proven sale. No machine/inventory writes. */
export type FinalStockHistoryRow={captured_at:string;slot_code:string;vms_product_id:string|null;current_qty:number|null;capacity:number|null};
export function observedFinalStockPeaks(
 selections:readonly (FinalXySelection&{productId:string|null})[],
 history:readonly FinalStockHistoryRow[], arrivedAt:string|null|undefined, readAt:string,
):Record<string,number>{
 const start=Date.parse(arrivedAt??""),end=Date.parse(readAt);
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>end)return {};
 const groups=new Map<string,typeof selections[number][]>();
 for(const row of selections){if(!row.productId||!row.vmsProductId)continue;const group=groups.get(row.productId)??[];group.push(row);groups.set(row.productId,group);}
 const snapshots=new Map<string,Map<string,FinalStockHistoryRow|null>>();
 for(const row of history){const time=Date.parse(row.captured_at);if(!Number.isFinite(time)||time<start||time>end)continue;const code=clean(row.slot_code).padStart(3,"0");const sample=snapshots.get(row.captured_at)??new Map<string,FinalStockHistoryRow|null>();sample.set(code,sample.has(code)?null:row);snapshots.set(row.captured_at,sample);}
 const peaks:Record<string,number>={};
 for(const [productId,lanes] of groups){
  for(const sample of snapshots.values()){
   let total=0,complete=true;
   for(const lane of lanes){const row=sample.get(lane.slotCode);if(!row||clean(row.vms_product_id)!==lane.vmsProductId||row.capacity!==lane.capacity||!integer(row.current_qty)||row.current_qty>lane.capacity){complete=false;break;}total+=row.current_qty;}
   if(complete)peaks[productId]=Math.max(peaks[productId]??0,total);
  }
 }
 return peaks;
}
