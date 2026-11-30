/** Product reference labels are independent of physical selection numbers.
 * Only Snacky's own product-images bucket may supply server-fetched photos.
 */
export type PhotoReferenceCandidate={id:string;name:string;imageUrl:string|null;vendorIds:string[]};
export const MAX_PHOTO_REFERENCES=240;
export function trustedPhotoReferenceUrl(value:unknown,storageOrigin:string|undefined):string|null{
 if(typeof value!=="string"||!storageOrigin)return null;
 try{
  const url=new URL(value),base=new URL(storageOrigin);
  if(url.protocol!=="https:"||base.protocol!=="https:"||url.origin!==base.origin||url.username||url.password||url.search||url.hash)return null;
  const prefix="/storage/v1/object/public/product-images/";
  if(!url.pathname.startsWith(prefix))return null;
  const path=decodeURIComponent(url.pathname.slice(prefix.length));
  if(!path||path.includes("\\")||path.split("/").some(part=>!part||part==="."||part==="..")||/[\x00-\x1f]/.test(path))return null;
  return url.href;
 }catch{return null;}
}
export function orderPhotoReferenceCandidates<T extends PhotoReferenceCandidate>(catalog:readonly T[],configuredVendorIds:readonly string[]):T[]{
 const configured=new Set(configuredVendorIds);
 return [...catalog].sort((a,b)=>Number(b.vendorIds.some(id=>configured.has(id)))-Number(a.vendorIds.some(id=>configured.has(id)))||a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
export function referenceLabel(index:number){return "R"+String(index+1).padStart(3,"0");}
export function uniquePhotoReferenceIds(rows:readonly {id:string;hash:string}[]):Set<string>{
 const owners=new Map<string,Set<string>>();
 for(const row of rows){const ids=owners.get(row.hash)??new Set<string>();ids.add(row.id);owners.set(row.hash,ids);}
 return new Set(rows.filter(row=>owners.get(row.hash)?.size===1).map(row=>row.id));
}
export type PhotoReferenceCoverage={catalogProducts:number;imagesAvailable:number;imagesIncluded:number;uniqueImages:number;missingOrAmbiguous:number;limitReached:boolean};
