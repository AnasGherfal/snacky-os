import { NextResponse } from "next/server";
import { strictSameOrigin } from "@/lib/request-origin";
import { readCompanyBody, CompanyRequestTooLarge } from "@/lib/company-request";
import { isRouteScopeId } from "@/lib/route-scope-id";
import { getCurrentProfile } from "@/lib/auth";
import { uploadRefillProofPhoto, uploadInventoryAdjustmentPhoto } from "@/lib/operator-actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request,{params}:{params:Promise<{id:string;stopId:string}>}){
  if(!strictSameOrigin(request))return json({success:false,error:"Request origin is not authorized."},403);
  const {id:routeId,stopId}=await params;
  if(!isRouteScopeId(routeId)||!isRouteScopeId(stopId))return json({success:false,error:"Invalid route or stop."},400);
  const profile=await getCurrentProfile();
  if(!profile||profile.active_status!=="active")return json({success:false,error:"Session expired. Sign in and retry the same photo."},401);
  const contentType=request.headers.get("content-type")??"";
  if(!contentType.toLowerCase().startsWith("multipart/form-data;"))return json({success:false,error:"A photo upload is required."},400);
  let form:FormData;
  try{
    const bytes=await readCompanyBody(request,12*1024*1024);
    form=await new Response(new Uint8Array(bytes),{headers:{"Content-Type":contentType}}).formData();
  }catch(error){
    return json({success:false,error:error instanceof CompanyRequestTooLarge?"Photo is too large. Select a smaller photo.":"Invalid photo upload."},error instanceof CompanyRequestTooLarge?413:400);
  }
  if(form.get("routeId")!==routeId||form.get("stopId")!==stopId)return json({success:false,error:"Photo does not belong to this stop."},400);
  const kind=form.get("uploadKind");
  if(kind!=="refill"&&kind!=="adjustment")return json({success:false,error:"Unknown photo upload kind."},400);
  try{
    // Shared existing server implementation retains assignment checks, exact
    // stop/machine matching, size/type checks and content-addressed proof paths.
    const result=kind==="refill"?await uploadRefillProofPhoto(form):await uploadInventoryAdjustmentPhoto(form);
    if(result.uploadUnavailable)return json({success:false,error:"Photo not saved. Retry the same photo."},503);
    return json({success:true,result});
  }catch(error){
    console.warn("[operator:proof-upload] Upload failed",{routeId,stopId,kind,error});
    return json({success:false,error:"Photo not saved. Check your connection and route access, then retry the same photo."},422);
  }
}
