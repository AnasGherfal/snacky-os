import "server-only";
import sharp from "sharp";
import {createHash} from "node:crypto";
import {MAX_PHOTO_REFERENCES,orderPhotoReferenceCandidates,referenceLabel,trustedPhotoReferenceUrl,uniquePhotoReferenceIds,type PhotoReferenceCandidate,type PhotoReferenceCoverage} from "@/lib/photo-reference-catalog";

type Reference={id:string;label:string;url:string;thumbnail:Buffer;hash:string};
type LoadedImage={thumbnail:Buffer;hash:string};
const IMAGE_MAX_BYTES=5*1024*1024;
const WIDTH=160,HEIGHT=180,LABEL_HEIGHT=26,PER_SHEET=24,COLUMNS=6;
const cache=new Map<string,{value:LoadedImage;expiresAt:number}>();
const ttl=15*60*1000;

async function downloadThumbnail(url:string,signal:AbortSignal):Promise<LoadedImage|null>{
 const cached=cache.get(url);
 if(cached&&cached.expiresAt>Date.now())return cached.value;
 try{
  const response=await fetch(url,{cache:"no-store",redirect:"error",signal});
  const type=response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const declared=Number(response.headers.get("content-length")??"0");
  if(!response.ok||!response.body||!["image/jpeg","image/png","image/webp"].includes(type??"")||declared>IMAGE_MAX_BYTES)return null;
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  try{
   while(true){
    const {value,done}=await reader.read();
    if(done)break;
    if(!value)continue;
    size+=value.byteLength;
    if(size>IMAGE_MAX_BYTES){await reader.cancel();return null;}
    chunks.push(value);
   }
  }finally{reader.releaseLock();}
  if(!size||signal.aborted)return null;
  const thumbnail=await sharp(Buffer.concat(chunks),{limitInputPixels:16000000,failOn:"error"})
   .rotate().resize(WIDTH,HEIGHT,{fit:"contain",background:"#ffffff"}).flatten({background:"#ffffff"})
   .jpeg({quality:88}).toBuffer();
  const value={thumbnail,hash:createHash("sha256").update(thumbnail).digest("hex")};
  if(cache.size>=300)cache.delete(cache.keys().next().value!);
  cache.set(url,{value,expiresAt:Date.now()+ttl});
  return value;
 }catch{return null;}
}

async function contactSheet(rows:readonly Reference[]):Promise<string>{
 const height=Math.ceil(rows.length/COLUMNS)*(HEIGHT+LABEL_HEIGHT);
 const layers:Array<{input:Buffer;left:number;top:number}>=[];
 for(const [i,row] of rows.entries()){
  const left=(i%COLUMNS)*WIDTH,top=Math.floor(i/COLUMNS)*(HEIGHT+LABEL_HEIGHT);
  layers.push({input:row.thumbnail,left,top});
  // Numeric labels only, never user/catalog text in SVG markup.
  const label=Buffer.from(`<svg width="${WIDTH}" height="${LABEL_HEIGHT}"><rect width="100%" height="100%" fill="#173b24"/><text x="80" y="18" text-anchor="middle" font-family="sans-serif" font-size="17" fill="white">${row.label}</text></svg>`);
  layers.push({input:label,left,top:top+HEIGHT});
 }
 const bytes=await sharp({create:{width:WIDTH*COLUMNS,height,channels:3,background:"#ffffff"}}).composite(layers).jpeg({quality:88}).toBuffer();
 return "data:image/jpeg;base64,"+bytes.toString("base64");
}

/** Bound network access, concurrency, decode size, image count and total fetch time.
 * Missing references never silently turn into verified recognition evidence. */
export async function buildPhotoReferenceSheets(catalog:readonly PhotoReferenceCandidate[],configuredVendorIds:readonly string[],storageOrigin:string|undefined){
 const candidates=orderPhotoReferenceCandidates(catalog,configuredVendorIds).flatMap(product=>{
  const url=trustedPhotoReferenceUrl(product.imageUrl,storageOrigin);
  return url?[{product,url}]:[];
 });
 const selected=candidates.slice(0,MAX_PHOTO_REFERENCES);
 const loaded:Array<Reference|null>=Array(selected.length).fill(null);
 let cursor=0;
 const signal=AbortSignal.timeout(14000);
 await Promise.all(Array.from({length:Math.min(12,selected.length)},async()=>{
  while(!signal.aborted){
   const i=cursor++;
   if(i>=selected.length)return;
   const {product,url}=selected[i];
   const image=await downloadThumbnail(url,signal);
   if(image)loaded[i]={id:product.id,label:referenceLabel(i),url,...image};
  }
 }));
 const references=loaded.filter((v):v is Reference=>v!==null);
 const uniqueIds=uniquePhotoReferenceIds(references);
 // Include duplicate photographs for context, but never authorize a match or correction using them.
 const labels=new Map(references.map(r=>[r.id,r.label]));
 const urls=new Map(references.map(r=>[r.id,r.url]));
 const sheets:string[]=[];
 for(let i=0;i<references.length;i+=PER_SHEET)sheets.push(await contactSheet(references.slice(i,i+PER_SHEET)));
 const coverage:PhotoReferenceCoverage={catalogProducts:catalog.length,imagesAvailable:candidates.length,imagesIncluded:references.length,uniqueImages:uniqueIds.size,missingOrAmbiguous:catalog.length-uniqueIds.size,limitReached:candidates.length>MAX_PHOTO_REFERENCES};
 return {sheets,labels,urls,uniqueIds,coverage};
}
