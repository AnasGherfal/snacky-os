type ProofUploadResult={photoUrl:string|null;photoPath:string|null;originalName:string;uploadUnavailable:boolean;persisted?:boolean};

/** Stable HTTP path: no build-specific Next Server Action identifier on the phone. */
async function uploadProof(form:FormData,kind:"refill"|"adjustment"):Promise<ProofUploadResult>{
  const routeId=String(form.get("routeId")??"");
  const stopId=String(form.get("stopId")??"");
  if(!routeId||!stopId)throw new Error("Route and stop are required.");
  form.set("uploadKind",kind);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),60000);
  try{
    const response=await fetch(`/api/operator/routes/${encodeURIComponent(routeId)}/stops/${encodeURIComponent(stopId)}/proof-upload`,{
      method:"POST",cache:"no-store",credentials:"same-origin",headers:{Accept:"application/json"},body:form,signal:controller.signal,
    });
    const payload=await response.json().catch(()=>null);
    const result=payload?.result;
    if(!response.ok||payload?.success!==true||!result||result.uploadUnavailable!==false||typeof result.originalName!=="string"||
       !(typeof result.photoPath==="string"&&result.photoPath.length>0)||
       !(typeof result.photoUrl==="string"&&result.photoUrl.length>0)){
      throw new Error(typeof payload?.error==="string"?payload.error:"Photo save not confirmed. Retry the same photo. If the app was updated, refresh it first.");
    }
    return result as ProofUploadResult;
  }catch(error){
    if(controller.signal.aborted)throw new Error("Photo upload timed out. Retry the same photo; existing saved proof will not be duplicated.");
    throw error;
  }finally{clearTimeout(timeout);}
}
export const uploadRefillProofPhoto=(form:FormData)=>uploadProof(form,"refill");
export const uploadInventoryAdjustmentPhoto=(form:FormData)=>uploadProof(form,"adjustment");
