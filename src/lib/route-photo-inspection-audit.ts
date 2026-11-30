import "server-only";
import {createHash} from "node:crypto";
import {getSupabaseAdminClient} from "@/lib/supabase-server";
import {validCompletionPhotoPath,type PhotoInspection} from "@/lib/xy-photo-selection-inspector";
type DB=NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
export type PhotoAuditActor={id:string;team_member_id?:string|null;full_name?:string|null;role?:string|null};
export type PhotoScope={routeId:string;stopId:string;machineId:string;profile:PhotoAuditActor};
export const PHOTO_INSPECTION_ACTION="xy_photo_inspection";
export const PHOTO_INSPECTION_STARTED="xy_photo_inspection_started";
export const PHOTO_INSPECTION_FAILED="xy_photo_inspection_failed";
export const PHOTO_INSPECTION_DEFERRED="xy_photo_inspection_deferred";
export const PHOTO_CORRECTION_APPROVED="xy_photo_correction_approved";
export function photoEventId(...parts:string[]){
 const hex=createHash("sha256").update(JSON.stringify(parts)).digest("hex");
 return hex.slice(0,8)+"-"+hex.slice(8,12)+"-5"+hex.slice(13,16)+"-8"+hex.slice(17,20)+"-"+hex.slice(20,32);
}
export async function currentCompletionPhoto(db:DB,scope:PhotoScope){
 const {data,error}=await db.from("machine_refill_history").select("machine_photo_path").eq("legacy_refill_id","route_stop:"+scope.stopId).eq("route_id",scope.routeId).eq("route_stop_id",scope.stopId).eq("machine_id",scope.machineId).maybeSingle();
 if(error)throw Error("Could not verify saved completion photo.");
 const path=data?.machine_photo_path;
 return validCompletionPhotoPath(path,scope.routeId,scope.stopId)?String(path):null;
}
export async function writePhotoAudit(db:DB,scope:PhotoScope,args:{id?:string;action:string;proofPath:string;inspectionId?:string;slotCode?:string;summary:string;after?:unknown;before?:unknown}){
 const {data,error}=await db.from("system_activity_logs").insert({
  ...(args.id?{id:args.id}:{}),actor_user_id:scope.profile.id,actor_team_member_id:scope.profile.team_member_id??null,actor_name:scope.profile.full_name??null,actor_role:scope.profile.role??null,
  action:args.action,entity_type:"machine_xy_layout",entity_id:scope.machineId,before_data:args.before??null,after_data:args.after??null,summary:args.summary,
  metadata:{route_id:scope.routeId,route_stop_id:scope.stopId,proof_path:args.proofPath,source:"photo_inspector",...(args.inspectionId?{photo_inspection_id:args.inspectionId}:{}),...(args.slotCode?{slot_code:args.slotCode}:{})}
 }).select("id").single();
 if(error||!data)throw Error(error?.code==="23505"?"PHOTO_EVENT_ALREADY_RECORDED":"Could not save photo audit evidence.");
 return String(data.id);
}
export async function photoAuditState(db:DB,scope:PhotoScope,proofPath:string){
 const {data,error}=await db.from("system_activity_logs").select("id,action,after_data,metadata,created_at").eq("entity_id",scope.machineId).contains("metadata",{route_id:scope.routeId,route_stop_id:scope.stopId,proof_path:proofPath}).in("action",[PHOTO_INSPECTION_ACTION,PHOTO_INSPECTION_STARTED,PHOTO_INSPECTION_FAILED,PHOTO_INSPECTION_DEFERRED,PHOTO_CORRECTION_APPROVED,"xy_slot_product_change","xy_slot_product_change_unverified","xy_slot_product_change_rejected"]).order("created_at",{ascending:false}).limit(180);
 if(error)throw Error("Could not load photo inspection audit.");
 const events=data??[];
 const latest=events.find(e=>e.action===PHOTO_INSPECTION_ACTION);
 const result=latest?.after_data as PhotoInspection|undefined;
 const inspection=result&&Array.isArray(result.results)&&result.proofPath===proofPath&&result.inspectionId===latest?.id?result:null;
 const attempts=events.filter(e=>e.action===PHOTO_INSPECTION_STARTED).length;
 const failure=events.find(e=>e.action===PHOTO_INSPECTION_FAILED);
 const start=events.find(e=>e.action===PHOTO_INSPECTION_STARTED);
 const pending=!inspection&&Boolean(start&&(!failure||Date.parse(start.created_at)>Date.parse(failure.created_at)));
 const related=inspection?events.filter(e=>(e.metadata as {photo_inspection_id?:string}|null)?.photo_inspection_id===inspection.inspectionId):[];
 const corrections:Record<string,"verified"|"unverified"|"rejected"|"submitted">={};
 for(const e of related){
  const slot=(e.metadata as {slot_code?:string}|null)?.slot_code;
  if(!slot||corrections[slot])continue;
  if(e.action==="xy_slot_product_change")corrections[slot]="verified";
  else if(e.action==="xy_slot_product_change_unverified")corrections[slot]="unverified";
  else if(e.action==="xy_slot_product_change_rejected")corrections[slot]="rejected";
  else if(e.action===PHOTO_CORRECTION_APPROVED)corrections[slot]="submitted";
 }
 return {inspection,attempts,pending,failed:!inspection&&!pending&&Boolean(failure),deferred:related.some(e=>e.action===PHOTO_INSPECTION_DEFERRED),corrections};
}
