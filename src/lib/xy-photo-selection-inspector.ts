/** Photo observations are proposals, never authoritative stock or product writes. */
import type {PhotoReferenceCoverage} from "./photo-reference-catalog";
export type InspectorCatalogProduct={id:string;name:string;vendorIds:string[];imageUrl?:string|null;sku?:string|null;brand?:string|null;barcode?:string|null;category?:string|null};
export type InspectorSlot={slotCode:string;vmsProductId:string|null;productName:string|null;currentQty:number|null;priceLyd:number|null;capacity?:number|null};
export type InspectorResult={slotCode:string;status:"match"|"possible_mismatch"|"needs_review"|"not_seen";xyProduct:string|null;xyQuantity:number|null;xyPrice:number|null;xyVmsProductId:string|null;xyCapacity:number|null;suggestedPriceLyd:number|null;detectedVmsProductId:string|null;detectedProduct:string|null;detectedProductId:string|null;confidence:"high"|"medium"|"low"|null;evidence:string|null;referenceChecked?:boolean;xyReferenceImage?:string|null;detectedReferenceImage?:string|null};
const clean=(v:unknown)=>String(v??"").trim();
export function inspectorSlotCode(v:unknown){const s=clean(v);return /^\d{1,3}$/.test(s)&&Number(s)>=1&&Number(s)<=60?s.padStart(3,"0"):null;}
export const INSPECTOR_SCHEMA={type:"object",additionalProperties:false,required:["photoQuality","observations"],properties:{photoQuality:{type:"string",enum:["good","partial","unreadable"]},observations:{type:"array",items:{type:"object",additionalProperties:false,required:["slotCode","productId","confidence","visualEvidence"],properties:{slotCode:{type:"string"},productId:{type:"string"},confidence:{type:"string",enum:["high","medium","low"]},visualEvidence:{type:"string"}}}}}} as const;
export function compareInspectorObservations(raw:unknown,slots:readonly InspectorSlot[],catalog:readonly InspectorCatalogProduct[],quality:unknown,references?:{uniqueIds:ReadonlySet<string>;urls:ReadonlyMap<string,string>;labels:ReadonlyMap<string,string>}){
 const allowed=new Map(catalog.map(p=>[p.id,p]));
 const bySlot=new Map<string,InspectorSlot>();const ambiguous=new Set<string>();
 for(const slot of slots){const code=inspectorSlotCode(slot.slotCode);if(!code)continue;if(bySlot.has(code))ambiguous.add(code);else bySlot.set(code,slot);}
 const detections=new Map<string,{product:InspectorCatalogProduct;confidence:"high"|"medium"|"low";evidence:string}>();const duplicates=new Set<string>();let rejected=0;
 for(const value of Array.isArray(raw)?raw.slice(0,120):[]){
  if(!value||typeof value!=="object"){rejected++;continue;}
  const row=value as Record<string,unknown>;const code=inspectorSlotCode(row.slotCode),product=allowed.get(clean(row.productId)),confidence=clean(row.confidence),evidence=clean(row.visualEvidence);
  if(!code||!bySlot.has(code)||ambiguous.has(code)||!product||!["high","medium","low"].includes(confidence)||evidence.length<3){rejected++;continue;}
  if(detections.has(code)){duplicates.add(code);rejected++;continue;}
  detections.set(code,{product,confidence:confidence as "high"|"medium"|"low",evidence:evidence.slice(0,200)});
 }
 const results:InspectorResult[]=[...bySlot.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([slotCode,slot])=>{
  const detection=detections.get(slotCode);
  const trustworthy=quality!=="unreadable"&&detection&&!ambiguous.has(slotCode)&&!duplicates.has(slotCode)&&detection.confidence==="high";
  const xyProducts=slot.vmsProductId===null?[]:catalog.filter(p=>p.vendorIds.includes(slot.vmsProductId!));
  const mapped=xyProducts.length===1;
  const expectedProduct=mapped?xyProducts[0]:null;
  const referenceLabel=detection?references?.labels.get(detection.product.id):null;
  const citedReference=Boolean(referenceLabel&&detection?.evidence.toUpperCase().split(/[^A-Z0-9]+/).includes(referenceLabel));
  const referenceChecked=Boolean(references&&expectedProduct&&detection&&citedReference&&references.uniqueIds.has(expectedProduct.id)&&references.uniqueIds.has(detection.product.id));
  const target=detection?.product.vendorIds.length===1?detection.product.vendorIds[0]:null;
  const prices=target?[...new Set(slots.filter(s=>s.vmsProductId===target&&typeof s.priceLyd==="number"&&s.priceLyd>0).map(s=>s.priceLyd!))]:[];
  const status=ambiguous.has(slotCode)||duplicates.has(slotCode)?"needs_review":!detection||quality==="unreadable"?"not_seen":!trustworthy||!mapped||detection.product.vendorIds.length!==1||(references&&!referenceChecked)?"needs_review":detection.product.vendorIds.includes(slot.vmsProductId!)?"match":"possible_mismatch";
  return {slotCode,status,xyProduct:slot.productName,xyQuantity:slot.currentQty,xyPrice:slot.priceLyd,xyVmsProductId:slot.vmsProductId,xyCapacity:slot.capacity??null,suggestedPriceLyd:prices.length===1?prices[0]:null,detectedVmsProductId:target,detectedProduct:detection?.product.name??null,detectedProductId:detection?.product.id??null,confidence:detection?.confidence??null,evidence:detection?.evidence??null,...(references?{referenceChecked,xyReferenceImage:expectedProduct?references.urls.get(expectedProduct.id)??null:null,detectedReferenceImage:detection?references.urls.get(detection.product.id)??null:null}:{})};
 });
 return {results,rejected};
}

export type PhotoInspection={inspectionId:string;proofPath:string;xyReadAt:string;analyzedAt:string;photoQuality:"good"|"partial"|"unreadable";results:InspectorResult[];rejected:number;referenceCoverage?:PhotoReferenceCoverage;ignoredVendorChannels?:string[];model?:string;usage:{inputTokens:number|null;outputTokens:number|null}|null};
export function isPhotoCorrectionCandidate(row:InspectorResult|undefined):row is InspectorResult{
 return Boolean(row&&row.status==="possible_mismatch"&&row.referenceChecked!==false&&row.confidence==="high"&&row.detectedProductId&&row.detectedVmsProductId&&row.xyVmsProductId&&row.detectedVmsProductId!==row.xyVmsProductId&&typeof row.xyQuantity==="number"&&Number.isSafeInteger(row.xyQuantity)&&row.xyQuantity>0&&typeof row.xyCapacity==="number"&&Number.isSafeInteger(row.xyCapacity)&&row.xyCapacity>=row.xyQuantity&&typeof row.xyPrice==="number"&&Number.isFinite(row.xyPrice)&&row.xyPrice>0);
}
export function photoCorrectionBaselineMatches(row:InspectorResult,slot:InspectorSlot,confirmedQty:unknown){
 return isPhotoCorrectionCandidate(row)&&inspectorSlotCode(slot.slotCode)===row.slotCode&&slot.vmsProductId===row.xyVmsProductId&&slot.currentQty===row.xyQuantity&&slot.capacity===row.xyCapacity&&slot.priceLyd===row.xyPrice&&confirmedQty===row.xyQuantity;
}
export function validCompletionPhotoPath(path:unknown,routeId:string,stopId:string){
 return typeof path==="string"&&path.startsWith(routeId+"/"+stopId+"-")&&!path.includes("..")&&!path.includes("\\")&&path.split("/").length===2&&/\.(?:jpe?g|png|webp)$/i.test(path);
}
