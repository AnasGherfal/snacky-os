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
  const raw=clean(row.vmsProductId),vmsProductId=raw&&!["0","0000","null","undefined"].includes(raw.toLowerCase())?raw:null;
  const qty=row.currentQty,capacity=row.capacity,price=row.priceLyd;
  if(expected.size>0&&!expected.has(slotCode)&&vmsProductId===null&&qty===255&&capacity===255)continue;
  if(!integer(qty)||!integer(capacity)||capacity<=0||qty>capacity){problems.push("Unreliable quantity or capacity: "+slotCode);continue;}
  if(vmsProductId===null&&qty!==0){problems.push("Stock without product identity: "+slotCode);continue;}
  if(vmsProductId!==null&&(typeof price!=="number"||!Number.isFinite(price)||price<=0)){problems.push("Unreliable selling price: "+slotCode);continue;}
  rows.push({slotCode,vmsProductId,currentQty:qty,capacity,priceLyd:typeof price==="number"&&Number.isFinite(price)?price:null});
 }
 return {rows:rows.sort((a,b)=>a.slotCode.localeCompare(b.slotCode)),problems};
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
){
 const added=new Map<string,number>(),live=new Map<string,number>();
 for(const row of filled)if(row.productId&&integer(row.quantity)&&row.quantity>0)added.set(row.productId,(added.get(row.productId)??0)+row.quantity);
 for(const row of selections)if(row.productId&&integer(row.currentQty))live.set(row.productId,(live.get(row.productId)??0)+row.currentQty);
 return [...added].flatMap(([productId,filledQty])=>{
  const finalQty=live.get(productId)??0;
  return finalQty<filledQty?[{productId,filledQty,finalQty}]:[];
 });
}
