/** Morning pickup is a recommendation, not a warehouse movement or a re-merchandising plan.
 * The approved product, machine and nightly planned quantity remain unchanged. */
export type MorningAllocation={slot_code?:unknown;current_qty?:unknown;capacity?:unknown;final_take_qty?:unknown;target_qty?:unknown;substituted?:unknown;transition_mode?:unknown};
export type MorningLine={id:string;stopId:string;machineId:string;productId:string;plannedQty:number;planAt:string|null;allocations:unknown;stopOrder:number;source?:string|null};
export type MorningSlot={slotCode:string;productId:string|null;vmsProductId:string|null;currentQty:number|null;capacity:number|null};
export type MorningBaseline={capturedAt:string;slots:MorningSlot[]};
export type MorningMachine={slots:MorningSlot[];expectedCodes:string[];baseline?:MorningBaseline|null;blocked?:boolean;readAt?:string|null};
export type MorningReason="manual_assignment"|"live_target"|"live_baseline"|"xy_unavailable"|"layout_changed"|"no_nightly_baseline"|"duplicate_assignment"|"planned_product_change"|"invalid_plan";
export type MorningRecommendation={id:string;stopId:string;machineId:string;productId:string;plannedQty:number;desiredQty:number;pickupQty:number;warehouseQty:number;reason:MorningReason;warehouseLimited:boolean;readAt:string|null};
const clean=(v:unknown)=>String(v??"").trim();
const units=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
export function morningSlotCode(v:unknown){const s=clean(v);return /^\d{1,4}$/.test(s)&&Number(s)>0?String(Number(s)).padStart(3,"0"):null;}
function safeSlotMap(slots:readonly MorningSlot[]){
 const byCode=new Map<string,MorningSlot>(),seen=new Set<string>();
 for(const row of slots){
  const code=morningSlotCode(row.slotCode);
  if(!code||seen.has(code))return null;
  seen.add(code);
  // Ignore only explicitly empty, unconfigured selections. A missing expected
  // configured selection still fails the completeness check below.
  if(!row.productId&&!row.vmsProductId&&(row.currentQty===0||row.currentQty===null)&&(row.capacity===0||row.capacity===null))continue;
  if(!units(row.currentQty)||!units(row.capacity)||row.capacity<=0||row.currentQty>row.capacity)return null;
  if(!row.productId&&(row.currentQty>0||row.vmsProductId))return null;
  if(row.productId&&!row.vmsProductId)return null;
  byCode.set(code,row);
 }
 return byCode.size?byCode:null;
}
function demand(line:MorningLine,machine:MorningMachine|undefined,duplicate:boolean):{desiredQty:number;reason:MorningReason}{
 const retain=(reason:MorningReason)=>({desiredQty:line.plannedQty,reason});
 if(!units(line.plannedQty)||line.plannedQty<=0)return retain("invalid_plan");
 // Explicit owner quantities may include new lanes or product replacements not yet programmed in XY.
 // Preserve the exact approved amount; only physical warehouse availability may cap it.
 if(line.source==="manual_admin_assignment")return retain("manual_assignment");
 if(duplicate)return retain("duplicate_assignment");
 if(!machine||machine.blocked||!machine.readAt)return retain("xy_unavailable");
 const live=safeSlotMap(machine.slots);
 const expected=machine.expectedCodes.map(morningSlotCode).filter((code):code is string=>Boolean(code));
 if(!live||!expected.length||expected.some(code=>!live.has(code)))return retain("layout_changed");
 const allocations=Array.isArray(line.allocations)?line.allocations as MorningAllocation[]:[];
 if(allocations.length){
  if(allocations.some(a=>!a||typeof a!=="object"))return retain("invalid_plan");
  if(allocations.some(a=>a.substituted===true||["empty_lane","replace_now"].includes(clean(a.transition_mode))))return retain("planned_product_change");
  if(allocations.some(a=>!units(a.current_qty)||!units(a.final_take_qty))||allocations.reduce((sum,a)=>sum+Number(a.final_take_qty),0)!==line.plannedQty)return retain("invalid_plan");
  let desiredQty=0;const seen=new Set<string>();
  for(const a of allocations){
   const code=morningSlotCode(a.slot_code),slot=code?live.get(code):undefined;
   if(!code||seen.has(code)||!slot||slot.productId!==line.productId||!units(slot.currentQty)||!units(slot.capacity))return retain("layout_changed");
   seen.add(code);
   if(units(a.capacity)&&a.capacity>0&&a.capacity!==slot.capacity)return retain("layout_changed");
   if(Number(a.current_qty)>slot.capacity)return retain("invalid_plan");
   // An approved partial take may be below the theoretical par. Preserve the
   // approved target (night stock + approved addition), not a larger AI target.
   const target=Math.min(slot.capacity,Number(a.current_qty)+Number(a.final_take_qty));
   desiredQty+=Math.max(0,target-slot.currentQty);
  }
  return {desiredQty,reason:"live_target"};
 }
 // Old product-total assignments need a coherent, recent NIGHT snapshot.
 // Never use a guessed first catalogue lane or assume a manual target is full capacity.
 const baseline=machine.baseline;
 const planAt=Date.parse(line.planAt??""),capturedAt=Date.parse(baseline?.capturedAt??"");
 if(!baseline||!Number.isFinite(planAt)||!Number.isFinite(capturedAt)||capturedAt>planAt||planAt-capturedAt>2*60*60*1000)return retain("no_nightly_baseline");
 const before=safeSlotMap(baseline.slots);
 if(!before)return retain("no_nightly_baseline");
 const old=[...before.entries()].filter(([,s])=>s.productId===line.productId);
 const current=[...live.entries()].filter(([,s])=>s.productId===line.productId);
 if(!old.length||old.length!==current.length)return retain("layout_changed");
 if(old.some(([code,s])=>{const next=live.get(code);return !next||next.productId!==s.productId||next.vmsProductId!==s.vmsProductId||next.capacity!==s.capacity;}))return retain("layout_changed");
 // A SKU which gained/lost/changed lanes since assignment needs manual review.
 const totalCapacity=old.reduce((sum,[,s])=>sum+Number(s.capacity),0);
 const oldStock=old.reduce((sum,[,s])=>sum+Number(s.currentQty),0);
 const liveStock=current.reduce((sum,[,s])=>sum+Number(s.currentQty),0);
 // Without explicit lane allocations, a target exceeding the old layout may be a merchandising change.
 // Do not silently shrink it using the old capacity, even for legacy/unknown sources.
 if(oldStock+line.plannedQty>totalCapacity)return retain("planned_product_change");
 return {desiredQty:Math.max(0,Math.min(totalCapacity,oldStock+line.plannedQty)-liveStock),reason:"live_baseline"};
}
export function buildMorningPickupRecommendations(lines:readonly MorningLine[],machines:ReadonlyMap<string,MorningMachine>,warehouse:ReadonlyMap<string,number>):MorningRecommendation[]{
 const groups=new Map<string,number>(),counts=new Map<string,number>();
 for(const line of lines){const key=JSON.stringify([line.machineId,line.productId]);groups.set(key,(groups.get(key)??0)+1);counts.set(line.id,(counts.get(line.id)??0)+1);}
 const sorted=[...lines].sort((a,b)=>a.stopOrder-b.stopOrder||a.id.localeCompare(b.id));
 const result=sorted.map(line=>{
  const machine=machines.get(line.machineId);
  const d=demand(line,machine,(groups.get(JSON.stringify([line.machineId,line.productId]))??0)>1||(counts.get(line.id)??0)>1);
  return {id:line.id,stopId:line.stopId,machineId:line.machineId,productId:line.productId,plannedQty:line.plannedQty,desiredQty:d.desiredQty,pickupQty:0,warehouseQty:warehouse.get(line.productId)??0,reason:d.reason,warehouseLimited:false,readAt:machine?.readAt??null};
 });
 const remaining=new Map<string,number>();
 for(const [id,qty] of warehouse)remaining.set(id,units(qty)?qty:0);
 // Protect every stop's original requirement before distributing incremental
 // overnight demand. The same warehouse units cannot be promised twice.
 for(const row of result){
  const available=remaining.get(row.productId)??0;
  row.pickupQty=Math.min(available,Math.max(0,Math.min(row.plannedQty,row.desiredQty)));
  remaining.set(row.productId,available-row.pickupQty);
 }
 for(const row of result){
  const available=remaining.get(row.productId)??0;
  const extra=Math.min(available,Math.max(0,row.desiredQty-row.pickupQty));
  row.pickupQty+=extra;remaining.set(row.productId,available-extra);
  row.warehouseLimited=row.pickupQty<row.desiredQty;
 }
 return result;
}
export function isFreshMorningRecommendation(reason:MorningReason){return reason==="live_target"||reason==="live_baseline";}
export function morningPickupAllowed(state:{status:string;assigned:boolean;stopStatuses:string[];hasPickup:boolean;hasPrepared:boolean;hasChecklist:boolean}){
 return state.assigned&&["assigned","in_progress"].includes(state.status)&&state.stopStatuses.length>0&&state.stopStatuses.every(s=>s==="pending")&&!state.hasPickup&&!state.hasPrepared&&!state.hasChecklist;
}

/** Bind automatic suggestions and durable operator drafts to the exact route
 * line identities and original quantities. A changed plan never inherits an
 * old checkmark or a stale morning proposal. */
export type PickupIdentity={routeStopItemId:string;routeStopId:string|null;machineId:string|null;productId:string;requestedQty:number;alreadyPickedQty:number;source?:string|null};
export function pickupPlanSignature(lines:readonly PickupIdentity[],mode:string){
 return JSON.stringify([mode,[...lines].map(line=>[line.routeStopItemId,line.routeStopId,line.machineId,line.productId,line.requestedQty,line.alreadyPickedQty]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]);
}
export function matchingMorningRecommendations(lines:readonly PickupIdentity[],raw:unknown):Map<string,MorningRecommendation>|null{
 if(!Array.isArray(raw)||raw.length!==lines.length)return null;
 const byId=new Map<string,MorningRecommendation>();
 const reasons:MorningReason[]=["manual_assignment","live_target","live_baseline","xy_unavailable","layout_changed","no_nightly_baseline","duplicate_assignment","planned_product_change","invalid_plan"];
 for(const value of raw){
  if(!value||typeof value!=="object")return null;
  const row=value as MorningRecommendation;
  if(typeof row.id!=="string"||byId.has(row.id)||!units(row.pickupQty)||!units(row.desiredQty)||!units(row.warehouseQty)||row.pickupQty>row.desiredQty||row.pickupQty>row.warehouseQty||!reasons.includes(row.reason)||typeof row.warehouseLimited!=="boolean")return null;
  byId.set(row.id,row);
 }
 if(lines.some(line=>{const row=byId.get(line.routeStopItemId);return !row||row.stopId!==line.routeStopId||row.machineId!==line.machineId||row.productId!==line.productId||row.plannedQty!==line.requestedQty||line.alreadyPickedQty>0||(line.source==="manual_admin_assignment"&&(row.reason!=="manual_assignment"||row.desiredQty!==line.requestedQty||(!row.warehouseLimited&&row.pickupQty!==line.requestedQty)));}))return null;
 return byId;
}
export type PickupDraftLine={id:string;quantity:number;reason:string;notes:string;morning?:MorningRecommendation};
/** Do not overwrite previously counted stock. Require a fresh checkmark if an older
 * automatic suggestion had reduced a manual assignment before this fix. */
export function manualPickupDraftNeedsReview(line:PickupIdentity,saved:PickupDraftLine){
 return line.source==="manual_admin_assignment"&&saved.quantity<line.requestedQty&&Boolean(saved.morning&&saved.morning.reason!=="manual_assignment"&&saved.morning.desiredQty<line.requestedQty);
}
export type PickupDraft={version:2;signature:string;touched:boolean;lines:PickupDraftLine[];checkedIds:string[];selectedStopIds:string[];extras:Array<{id:string;targetStopId:string;productId:string;quantity:number;reason:string;notes:string}>;morningCheckedAt:string|null};
export function restorePickupDraft(raw:unknown,identities:readonly PickupIdentity[],mode:string):PickupDraft|null{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const draft=raw as PickupDraft;
 if(draft.version!==2||draft.touched!==true||draft.signature!==pickupPlanSignature(identities,mode)||!Array.isArray(draft.lines)||draft.lines.length!==identities.length||!Array.isArray(draft.checkedIds)||!Array.isArray(draft.selectedStopIds)||!Array.isArray(draft.extras))return null;
 const ids=new Set(identities.map(row=>row.routeStopItemId)),stopIds=new Set(identities.map(row=>row.routeStopId));
 const seen=new Set<string>();
 for(const row of draft.lines){
  if(!row||!ids.has(row.id)||seen.has(row.id)||!units(row.quantity)||row.quantity>100000||typeof row.reason!=="string"||typeof row.notes!=="string")return null;
  seen.add(row.id);
 }
 if(draft.checkedIds.some(id=>!ids.has(id))||draft.selectedStopIds.some(id=>!stopIds.has(id))||new Set(draft.checkedIds).size!==draft.checkedIds.length||new Set(draft.selectedStopIds).size!==draft.selectedStopIds.length)return null;
 if(draft.morningCheckedAt!==null&&(typeof draft.morningCheckedAt!=="string"||!Number.isFinite(Date.parse(draft.morningCheckedAt))))return null;
 if(draft.extras.length>500||draft.extras.some(row=>!row||typeof row.id!=="string"||typeof row.targetStopId!=="string"||(row.targetStopId!==""&&!stopIds.has(row.targetStopId))||typeof row.productId!=="string"||!units(row.quantity)||row.quantity>100000||typeof row.reason!=="string"||typeof row.notes!=="string"))return null;
 return draft;
}

/** Actual additions can exceed the old nightly allocation when more units
 * were picked. Use a verified physical lane capacity as an absolute upper
 * bound, not the current XY count as a pre-fill baseline: the operator may
 * already have programmed the final quantity. This is a manual entry limit,
 * never an inference that all picked products were filled. */
export function actualLaneEntryLimit(input:{plannedAddition:number;plannedStart:number;plannedCapacity:number;bagRemaining:number;nightPlanQty:number;pickedForStopQty:number|null;productId:string;slotCode:unknown;isProductChange:boolean;liveSlots:readonly {slotCode:string;productId:string|null;capacity:number;currentQty:number;liveStockKnown?:boolean}[]}){
 const planned=units(input.plannedAddition)?input.plannedAddition:0;
 const available=units(input.bagRemaining)?input.bagRemaining:0;
 const oldSpace=units(input.plannedCapacity)&&input.plannedCapacity>0?Math.max(0,input.plannedCapacity-input.plannedStart):planned;
 let ceiling=Math.min(planned,oldSpace);
 const code=morningSlotCode(input.slotCode);
 const matches=input.liveSlots.filter(slot=>morningSlotCode(slot.slotCode)===code);
 const slot=matches.length===1?matches[0]:undefined;
 if(!input.isProductChange&&units(input.pickedForStopQty)&&input.pickedForStopQty>input.nightPlanQty&&code&&slot?.liveStockKnown===true&&slot.productId===input.productId&&units(slot.capacity)&&slot.capacity>0&&units(slot.currentQty)&&slot.currentQty<=slot.capacity){
  ceiling=slot.capacity;
 }
 return Math.min(available,Math.max(0,ceiling));
}
