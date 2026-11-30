import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import sharp from "sharp";
import {stripTypeScriptTypes} from "node:module";
import {createHash} from "node:crypto";
import * as referenceHelpers from "../src/lib/photo-reference-catalog.ts";
import {summarizePhotoAssessment} from "../src/lib/photo-inspection-assessment.ts";
import {trustedPhotoReferenceUrl,orderPhotoReferenceCandidates,referenceLabel,uniquePhotoReferenceIds} from "../src/lib/photo-reference-catalog.ts";
import {compareInspectorObservations,isPhotoCorrectionCandidate} from "../src/lib/xy-photo-selection-inspector.ts";
import {prepareFinalXyReadback} from "../src/lib/operator-xy-final-review.ts";
import {photoAiFailure} from "../src/lib/photo-ai-connection.ts";

const base="https://snacky.example.supabase.co";
const url=base+"/storage/v1/object/public/product-images/xy-laviva.jpg";
test("only the trusted Snacky product image bucket can be fetched on the server",()=>{
 assert.equal(trustedPhotoReferenceUrl(url,base),url);
 for(const invalid of ["http://127.0.0.1/secret","https://evil.example"+new URL(url).pathname,base+"/storage/v1/object/public/refill-photos/proof.jpg",url+"?token=private",base+"/storage/v1/object/public/product-images/%2e%2e%2fprivate.jpg",base+"/storage/v1/object/public/product-images/%5csecret.jpg","file:///etc/passwd"])assert.equal(trustedPhotoReferenceUrl(invalid,base),null);
 assert.equal(trustedPhotoReferenceUrl(url,undefined),null);
});
const catalog=[{id:"red",name:"Laviva red",vendorIds:["red-xy"],imageUrl:url},{id:"white",name:"Laviva white",vendorIds:["white-xy"],imageUrl:url.replace("laviva","white")}];
const lane={slotCode:"021",vmsProductId:"red-xy",productName:"Laviva red",currentQty:16,capacity:16,priceLyd:3};
const refs={uniqueIds:new Set(["red","white"]),urls:new Map(catalog.map(p=>[p.id,p.imageUrl])),labels:new Map([["red","R001"],["white","R002"]])};
const obs={slotCode:"021",productId:"white",confidence:"high",visualEvidence:"R002, white wrapper and legible selection 021"};
test("reference sheets prioritize current products and retain distinct labels without machine numbering",()=>{
 assert.deepEqual(orderPhotoReferenceCandidates(catalog,["white-xy"]).map(p=>p.id),["white","red"]);
 assert.equal(referenceLabel(0),"R001");
 assert.equal(referenceLabel(158),"R159");
 assert.deepEqual([...uniquePhotoReferenceIds([{id:"red",hash:"same"},{id:"white",hash:"same"},{id:"chips",hash:"unique"}])],["chips"]);
});
test("a visually proposed mismatch requires both distinct loaded references and cited label",()=>{
 const good=compareInspectorObservations([obs],[lane],catalog,"good",refs).results[0];
 assert.equal(good.status,"possible_mismatch");assert.equal(good.referenceChecked,true);
 assert.equal(good.xyReferenceImage,catalog[0].imageUrl);assert.equal(good.detectedReferenceImage,catalog[1].imageUrl);
 assert.equal(isPhotoCorrectionCandidate(good),true);
 for(const bad of [{...refs,uniqueIds:new Set(["red"])},{...refs,uniqueIds:new Set(["white"])},{...refs,uniqueIds:new Set()}]){
  const row=compareInspectorObservations([obs],[lane],catalog,"good",bad).results[0];assert.equal(row.status,"needs_review");assert.equal(isPhotoCorrectionCandidate(row),false);
 }
 for(const observation of [{...obs,visualEvidence:"white wrapper, no reference"},{...obs,visualEvidence:"R001 white wrapper"},{...obs,confidence:"medium"}]){
  const row=compareInspectorObservations([observation],[lane],catalog,"good",refs).results[0];assert.equal(row.status,"needs_review");
 }
 const match=compareInspectorObservations([{...obs,productId:"red",visualEvidence:"R001 red package"}],[lane],catalog,"good",refs).results[0];assert.equal(match.status,"match");
 assert.equal(compareInspectorObservations([obs],[lane],catalog,"unreadable",refs).results[0].status,"not_seen");
});
test("photo scan uses machine-specific authoritative layout; nonexistent HTMall channels are not audited",()=>{
 const real=["001","003","005","007","009","011","013","015","017","019","021","024","025","027"].map(slotCode=>({...lane,slotCode}));
 const placeholders=["002","004","006","008","010","012","014","016","018","020"].map(slotCode=>({slotCode,vmsProductId:null,currentQty:5,capacity:16,priceLyd:null,vendorUnassigned:true}));
 const prepared=prepareFinalXyReadback([...real,...placeholders],real.map(r=>r.slotCode),[]);
 assert.deepEqual(prepared.problems,[]);
 assert.deepEqual(prepared.rows.map(r=>r.slotCode),real.map(r=>r.slotCode));
 assert.equal(compareInspectorObservations([{...obs,slotCode:"012"}],real,catalog,"good",refs).rejected,1);
 assert.ok(prepareFinalXyReadback([...real,...placeholders],[...real.map(r=>r.slotCode),"012"],[]).problems.length);
});
test("AI gateway failures distinguish rejected credentials from account verification without exposing provider data",()=>{
 assert.equal(photoAiFailure(401,"vercel_gateway",{error:{message:"secret"}}).code,"PHOTO_AI_ACCESS_REQUIRED");
 assert.equal(photoAiFailure(403,"vercel_gateway",{error:{code:"customer_verification_required"}}).code,"PHOTO_AI_ACCOUNT_VERIFICATION_REQUIRED");
 assert.equal(photoAiFailure(402,"vercel_gateway").code,"PHOTO_AI_CREDITS_REQUIRED");
});
test("live route includes actual image sheets, shared selection scope and guarded server correction",()=>{
 const endpoint=fs.readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/photo-inspector/route.ts","utf8");
 const images=fs.readFileSync("src/lib/photo-reference-images.ts","utf8");
 const write=fs.readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/xy-slot-product/route.ts","utf8");
 const ui=fs.readFileSync("src/components/operator/RoutePhotoInspector.tsx","utf8");
 assert.match(endpoint,/prepareFinalXyReadback\(rawLayout/);
 assert.match(endpoint,/buildPhotoReferenceSheets\(referenceCatalog/);
 assert.match(endpoint,/references\.sheets\.map\(image_url/);
 assert.match(endpoint,/compareInspectorObservations\(parsed\.observations,layout,catalog,parsed\.photoQuality,references\)/);
 assert.match(endpoint,/if\(!references\.uniqueIds\.size\)/);
 assert.match(images,/trustedPhotoReferenceUrl\(product\.imageUrl,storageOrigin\)/);
 assert.match(images,/redirect:"error"/);
 assert.match(images,/if\(size>IMAGE_MAX_BYTES\)/);
 assert.match(images,/limitInputPixels/);
 assert.match(write,/candidate\.referenceChecked!==true/);
 assert.match(write,/photoCorrectionBaselineMatches/);
 assert.match(ui,/row\.referenceChecked===true/);
 assert.match(ui,/referenceCoverage\.imagesIncluded/);
 assert.doesNotMatch(endpoint,/setXySlotProduct\(/);
});

test("real image builder decodes reference photos, assembles labeled sheets and rejects duplicate images",async()=>{
 const red=await sharp({create:{width:32,height:80,channels:3,background:"#aa0000"}}).jpeg().toBuffer();
 const blue=await sharp({create:{width:32,height:80,channels:3,background:"#0000aa"}}).jpeg().toBuffer();
 const source=stripTypeScriptTypes(fs.readFileSync("src/lib/photo-reference-images.ts","utf8")).replace(/^import[\s\S]*?;\s*$/gm,"").replace(/\bexport /g,"");
 const requests=[];
 const imports={sharp,createHash,...referenceHelpers,fetch:async(url,options)=>{requests.push({url,options});return new Response(url.endsWith("blue.jpg")?blue:red,{headers:{"content-type":"image/jpeg"}});}};
 const {buildPhotoReferenceSheets}=new Function(...Object.keys(imports),source+"\nreturn {buildPhotoReferenceSheets};")(...Object.values(imports));
 const products=[...catalog,{id:"duplicate",name:"Duplicate red",vendorIds:["d"],imageUrl:catalog[0].imageUrl},{id:"blue",name:"Blue",vendorIds:["b"],imageUrl:base+"/storage/v1/object/public/product-images/blue.jpg"},{id:"external",name:"External",vendorIds:[],imageUrl:"https://example.invalid/item.jpg"}];
 const pack=await buildPhotoReferenceSheets(products,["red-xy"],base);
 assert.equal(pack.coverage.imagesIncluded,4);
 assert.equal(pack.coverage.uniqueImages,1);
 assert.deepEqual([...pack.uniqueIds],["blue"]);
 assert.equal(pack.sheets.length,1);
 const image=await sharp(Buffer.from(pack.sheets[0].split(",")[1],"base64")).metadata();
 assert.equal(image.format,"jpeg");assert.equal(image.width,960);
 assert.ok(requests.every(r=>r.options.redirect==="error"&&r.url.startsWith(base)));
});
test("accuracy comes from checked actual products, not agreement with XY",()=>{
 const rows=[{slotCode:"001",detectedProductId:"a",confidence:"high",status:"match"},{slotCode:"003",detectedProductId:"b",confidence:"high",status:"possible_mismatch"},{slotCode:"005",detectedProductId:null,confidence:null,status:"not_seen"},{slotCode:"007",detectedProductId:null,confidence:null,status:"not_seen"}];
 assert.equal(summarizePhotoAssessment(rows,{}).exactRecognitionRate,null);
 const result=summarizePhotoAssessment(rows,{"001":"correct","003":"incorrect","005":"missed","007":"not_visible"});
 assert.equal(result.exactRecognitionRate,1/3);assert.equal(result.highConfidencePrecision,1/2);assert.equal(result.reviewed,4);
 assert.equal(summarizePhotoAssessment(rows,{"005":"correct"}).reviewed,0);
});
