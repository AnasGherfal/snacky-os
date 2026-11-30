/** Only real vendor-returned codes, previously configured codes, or recorded
 * shipment codes are evidence. A gap in numbering is never a physical lane. */
export type XyLayoutEvidenceRow = {
  slotCode: string;
  currentQty: number | null;
  capacity: number | null;
  previouslyConfigured: boolean;
  lastShipmentDate: string | null;
  state: "unassigned" | "missing_from_read" | "hidden_configured_conflict";
};
export type XyLayoutEvidence = {
  reportedCount: number;
  assignedCount: number;
  review: XyLayoutEvidenceRow[];
  confirmedAbsentCodes: string[];
  shipmentLookup: "complete" | "limited" | "unavailable" | "not_needed";
};
export function xyEvidenceCode(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  return /^\d{1,4}$/.test(raw) && Number(raw) > 0 ? String(Number(raw)).padStart(3, "0") : null;
}
export function hasXyAssignedProduct(value: unknown): boolean {
  const raw = String(value ?? "").trim().toLowerCase();
  return Boolean(raw && !/^(?:0+|null|undefined)$/.test(raw));
}
type Lane = {slotCode:string;vmsProductId:string|null;currentQty:number|null;capacity:number|null};
export function buildXyLayoutEvidence(live:readonly Lane[], configured:readonly string[], hidden:readonly string[], shipments:readonly {slotCode:unknown;date:unknown}[]=[], shipmentLookup:XyLayoutEvidence["shipmentLookup"]="not_needed"):XyLayoutEvidence {
  const known = new Set(configured.map(xyEvidenceCode).filter(Boolean));
  const absent = new Set(hidden.map(xyEvidenceCode).filter((code):code is string=>code!==null));
  const shipped = new Map<string,string>();
  for(const entry of shipments){
    const code=xyEvidenceCode(entry.slotCode), date=String(entry.date??"");
    if(code && /^\d{4}-\d{2}-\d{2}$/.test(date) && date>(shipped.get(code)??""))shipped.set(code,date);
  }
  const review = new Map<string,XyLayoutEvidenceRow>();
  const reported = new Set<string>();
  const assigned = new Set<string>();
  for(const row of live){
    const code=xyEvidenceCode(row.slotCode);
    if(!code)continue;
    reported.add(code);
    const isAssigned=hasXyAssignedProduct(row.vmsProductId);
    if(isAssigned&&!absent.has(code)){assigned.add(code);review.delete(code);continue;}
    if(absent.has(code)&&!isAssigned)continue;
    if(assigned.has(code))continue;
    review.set(code,{slotCode:code,currentQty:row.currentQty,capacity:row.capacity,previouslyConfigured:known.has(code),lastShipmentDate:shipped.get(code)??null,state:absent.has(code)?"hidden_configured_conflict":"unassigned"});
  }
  // A missing response is not a zero stock count, nor proof of a missing coil.
  for(const code of [...known,...shipped.keys()]){
    if(!code||reported.has(code)||absent.has(code))continue;
    review.set(code,{slotCode:code,currentQty:null,capacity:null,previouslyConfigured:known.has(code),lastShipmentDate:shipped.get(code)??null,state:"missing_from_read"});
  }
  return {reportedCount:reported.size,assignedCount:assigned.size,review:[...review.values()].sort((a,b)=>Number(Boolean(b.lastShipmentDate||b.previouslyConfigured))-Number(Boolean(a.lastShipmentDate||a.previouslyConfigured))||a.slotCode.localeCompare(b.slotCode,undefined,{numeric:true})),confirmedAbsentCodes:[...absent].sort(),shipmentLookup};
}
