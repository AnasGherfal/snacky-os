"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {useLanguage} from "@/components/I18nProvider";
import {ProductThumbnail} from "@/components/ProductThumbnail";
import {isPhotoCorrectionCandidate,type InspectorResult,type PhotoInspection} from "@/lib/xy-photo-selection-inspector";

type CorrectionState="verified"|"unverified"|"rejected"|"submitted";
type Audit={inspection:PhotoInspection|null;attempts:number;pending:boolean;failed:boolean;failureCode?:string|null;providerStatus?:number|null;deferred:boolean;corrections:Record<string,CorrectionState>};
type Status={ok:boolean;configured:boolean;proofPath:string|null;audit:Audit|null};
type ReviewState={blocking:boolean;working:boolean};
type LaneApproval={checked:boolean;price:string};

export function RoutePhotoInspector({routeId,stopId,proofReady,proofRevision,disabled,onReviewState,onCorrected}:{routeId:string;stopId:string;proofReady:boolean;proofRevision:number;disabled:boolean;onReviewState:(state:ReviewState)=>void;onCorrected:()=>void}){
 const {locale}=useLanguage(),ar=locale==="ar",tr=(en:string,arabic:string)=>ar?arabic:en;
 const endpoint=`/api/operator/routes/${routeId}/stops/${stopId}/photo-inspector`;
 const [status,setStatus]=useState<Status|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[approvals,setApprovals]=useState<Record<string,LaneApproval>>({}),[reviewReason,setReviewReason]=useState(""),[activeCorrection,setActiveCorrection]=useState<string|null>(null);
 const running=useRef(false),generation=useRef(0);
 const loadStatus=useCallback(async()=>{
  const response=await fetch(endpoint,{cache:"no-store"});
  const data=await response.json();
  if(!response.ok||data?.ok!==true)throw Error(data?.error||"Inspector unavailable.");
  return data as Status;
 },[endpoint]);
 const inspection=status?.audit?.inspection??null;
 const audit=status?.audit;
 const unresolved=inspection?.results.filter(row=>row.status!=="match"&&audit?.corrections[row.slotCode]!=="verified")??[];
 // Presentation only: keep the original unresolved set and completion gate intact.
 const actionable=unresolved.filter(row=>isPhotoCorrectionCandidate(row)&&row.referenceChecked===true&&!audit?.corrections[row.slotCode]&&!audit?.deferred);
 const actionableCodes=new Set(actionable.map(row=>row.slotCode));
 const manualReview=unresolved.filter(row=>!actionableCodes.has(row.slotCode));
 const uncertainWrites=manualReview.filter(row=>["unverified","submitted","rejected"].includes(audit?.corrections[row.slotCode]??""));
 const reviewed=inspection?.results.filter(row=>row.status==="match"||audit?.corrections[row.slotCode]==="verified")??[];
 const working=busy||activeCorrection!==null||(proofReady&&!status&&!error);
 const blocking=working||Boolean(proofReady&&inspection&&unresolved.length>0&&!audit?.deferred);
 useEffect(()=>{onReviewState({blocking,working});},[blocking,working,onReviewState]);

 const requestAnalysis=useCallback(async(retry:boolean,auto:boolean)=>{
  if(running.current)return;
  const seq=++generation.current;running.current=true;setBusy(true);setError("");
  try{
   const next=await loadStatus();
   if(seq!==generation.current)return;
   setStatus(next);
   if(!next.configured||!next.proofPath||next.audit?.inspection||next.audit?.pending||(next.audit?.failed&&!retry)||(next.audit?.attempts??0)>=2)return;
   if(!auto&&!retry)return;
   const response=await fetch(endpoint,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({proofPath:next.proofPath,retry})});
   const data=await response.json().catch(()=>null);
   const refreshed=await loadStatus();
   if(seq!==generation.current)return;
   setStatus(refreshed);
   if(!response.ok||data?.ok!==true)setError(data?.error||"Photo analysis unavailable. Review the machine manually.");
  }catch(cause){if(seq===generation.current)setError(cause instanceof Error?cause.message:"Photo analysis unavailable.");}
  finally{running.current=false;if(seq===generation.current)setBusy(false);}
 },[endpoint,loadStatus]);

 // Start automatically ONLY after the server has durably saved completion proof.
 // The server also deduplicates by exact proof path; remounts cannot bill it again.
 useEffect(()=>{
  if(!proofReady||disabled)return;
  // Schedule the asynchronous inspection after React commits the saved proof.
  // Cancel an unstarted request if the proof or the visit changes.
  const timer=window.setTimeout(()=>{void requestAnalysis(false,true);},0);
  return ()=>window.clearTimeout(timer);
 },[proofReady,proofRevision,disabled,requestAnalysis]);

 async function correct(row:InspectorResult){
  if(!inspection||!status?.proofPath||!isPhotoCorrectionCandidate(row)||row.referenceChecked!==true||working||disabled||audit?.deferred||audit?.corrections[row.slotCode])return;
  const approval=approvals[row.slotCode];
  const price=Number(approval?.price??row.suggestedPriceLyd??"");
  if(!approval?.checked||!Number.isFinite(price)||price<=0||price>1000||Math.abs(price*100-Math.round(price*100))>0.0001){
   setError(tr("Confirm the physical lane and enter the correct selling price.","أكد الخانة الفعلية وأدخل سعر البيع الصحيح."));return;
  }
  setActiveCorrection(row.slotCode);setError("");
  try{
   const response=await fetch(`/api/operator/routes/${routeId}/stops/${stopId}/xy-slot-product`,{
    method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({slotCode:row.slotCode,productId:row.detectedProductId,priceLyd:price,queueOnOffline:false,photoInspectionId:inspection.inspectionId,photoConfirmedQty:row.xyQuantity,photoLaneChecked:true,physicalChangeConfirmed:true,laneDisabledConfirmed:true})
   });
   const payload=await response.json().catch(()=>null);
   // A successful HTTP status or XY acknowledgement alone is not verification.
   const next=await loadStatus();setStatus(next);
   if(!response.ok||payload?.success!==true||payload?.verified!==true||next.audit?.corrections[row.slotCode]!=="verified"){
    setError(payload?.error||tr("Correction not verified. Do not resend; keep the lane disabled and ask management.","لم يتم التحقق من التصحيح. لا تعد الإرسال؛ أبقِ الخانة معطلة وراجع الإدارة."));
   }
   if(payload?.verified===true)onCorrected();
  }catch{
   setError(tr("Correction outcome is unknown. Do not resend. Refresh status and check XY manually.","نتيجة التصحيح غير معروفة. لا تعد الإرسال. حدّث الحالة وتحقق من XY يدوياً."));
   try{setStatus(await loadStatus());}catch{/* existing audit remains */}
  }finally{setActiveCorrection(null);}
 }

 async function defer(){
  if(!inspection||!status?.proofPath||working||disabled||reviewReason.trim().length<10)return;
  setBusy(true);setError("");
  try{
   const response=await fetch(endpoint,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"defer",inspectionId:inspection.inspectionId,proofPath:status.proofPath,reason:reviewReason.trim()})});
   const result=await response.json();if(!response.ok||result.ok!==true)throw Error(result.error||"Review was not saved.");
   setStatus(await loadStatus());
  }catch(cause){setError(cause instanceof Error?cause.message:"Review was not saved.");}
  finally{setBusy(false);}
 }

 const labels={match:tr("Possible match","مطابقة محتملة"),possible_mismatch:tr("Possible wrong product","احتمال منتج خاطئ"),needs_review:tr("Needs review","تحتاج مراجعة"),not_seen:tr("Not identified","لم يتم التعرف")};
 const outcomes={verified:tr("XY correction verified","تم التحقق من التصحيح عبر XY"),unverified:tr("Sent, not verified","أُرسل دون تحقق"),rejected:tr("XY rejected correction","رفض XY التصحيح"),submitted:tr("Approval saved; outcome unknown","تم حفظ الموافقة؛ النتيجة غير مؤكدة")};

 const renderSelection=(row:InspectorResult)=>{
    const outcome=audit?.corrections[row.slotCode],candidate=isPhotoCorrectionCandidate(row)&&row.referenceChecked===true;
    const approval=approvals[row.slotCode]??{checked:false,price:row.suggestedPriceLyd===null?"":String(row.suggestedPriceLyd)};
    return <article key={row.slotCode} className={`rounded-xl border p-3 ${outcome==="verified"?"border-emerald-200 bg-emerald-50":row.status==="possible_mismatch"?"border-rose-300 bg-rose-50":"border-slate-200 bg-slate-50"}`}>
     <div className="flex flex-wrap items-center justify-between gap-2"><strong dir="ltr">{row.slotCode}</strong><span className="text-xs font-bold">{outcome?outcomes[outcome]:labels[row.status]}</span></div>
     <div className="mt-2 grid grid-cols-2 gap-3 text-sm"><div><p className="text-xs text-slate-500">XY</p><b>{row.xyProduct??"—"}</b><p>{tr("Stock","الكمية")}: {row.xyQuantity??"—"} · {row.xyPrice??"—"} LYD</p></div><div><p className="text-xs text-slate-500">{tr("Photo AI","الصورة")}</p><b>{row.detectedProduct??"—"}</b><p className="text-xs">{row.confidence??"—"}</p></div></div>
     <div className="mt-2 grid grid-cols-2 gap-3"><div><ProductThumbnail imageUrl={row.xyReferenceImage??null} name={row.xyProduct??"XY"} size="lg"/></div><div><ProductThumbnail imageUrl={row.detectedReferenceImage??null} name={row.detectedProduct??tr("Unidentified","غير معروف")} size="lg"/></div></div>
     {row.referenceChecked!==true?<p className="mt-2 text-xs font-medium text-amber-800">{tr("No distinct cited reference for both products. Physical review required; AI correction unavailable.","لا توجد صور مرجعية مميزة للمنتجين مع إشارة واضحة إليها. يلزم فحص فعلي؛ التصحيح بالذكاء الاصطناعي غير متاح.")}</p>:null}
     {row.evidence?<p className="mt-2 text-xs text-slate-600">{row.evidence}</p>:null}
     {candidate&&!outcome&&!audit?.deferred?<div className="mt-3 space-y-2 rounded-lg border bg-white p-3">
      <label className="block text-sm font-semibold">{tr("Correct selling price (LYD)","سعر البيع الصحيح (د.ل)")}
       <input type="number" inputMode="decimal" min="0.01" max="1000" step="0.01" className="field-input mt-1 w-full" value={approval.price} disabled={working||disabled} onChange={e=>setApprovals(prev=>({...prev,[row.slotCode]:{...approval,price:e.target.value,checked:false}}))}/></label>
      <label className="flex min-h-12 items-start gap-2 text-sm font-medium"><input type="checkbox" className="mt-1 size-5 shrink-0" checked={approval.checked} disabled={working||disabled} onChange={e=>setApprovals(prev=>({...prev,[row.slotCode]:{...approval,checked:e.target.checked}}))}/>
       {tr(`I checked all ${row.xyQuantity} units are ${row.detectedProduct}, the lane is temporarily disabled from vending, and the price above is correct.`,`راجعت كل الوحدات وعددها ${row.xyQuantity} من منتج ${row.detectedProduct}، والخانة معطلة مؤقتاً عن البيع، والسعر أعلاه صحيح.`)}</label>
      <button type="button" className="btn-primary min-h-12 w-full" disabled={working||disabled||!approval.checked||!(Number(approval.price)>0)} onClick={()=>void correct(row)}>{activeCorrection===row.slotCode?tr("Verifying XY…","جارٍ التحقق من XY…"):tr("Approve product correction & verify","اعتماد تصحيح المنتج والتحقق")}</button>
      <p className="text-xs text-slate-600">{tr("If the physical count is different or the lane is mixed, correct it manually. Do not approve this suggestion.","إذا كانت الكمية الفعلية مختلفة أو الخانة مختلطة، صحّحها يدوياً ولا تعتمد هذا الاقتراح.")}</p>
     </div>:null}
     {outcome==="verified"?<p className="mt-2 text-xs font-medium text-emerald-900">{tr("Verified in XY. Re-enable the lane only after checking the machine.","تم التحقق عبر XY. أعد تفعيل الخانة بعد مراجعة الماكينة.")}</p>:outcome?<p className="mt-2 text-xs font-medium text-amber-900">{tr("Do not repeat this command. Verify the machine and notify management.","لا تكرر الأمر. تحقق من الماكينة وأبلغ الإدارة.")}</p>:null}
    </article>;
 };

 return <section id="machine-photo-inspector" className="scroll-mt-24 space-y-3 rounded-xl border border-slate-200 bg-white p-4" dir={ar?"rtl":"ltr"}>
  <header><h2 className="text-base font-bold text-slate-950 sm:text-lg">{tr("Automatic product inspection","الفحص التلقائي للمنتجات")}</h2>
   <p className="mt-1 text-sm leading-5 text-slate-600">{tr("Compare the saved photo with XY. Only approved corrections change product settings.","قارن الصورة المحفوظة مع XY. لا تتغير إعدادات المنتجات إلا بعد اعتماد التصحيح.")}</p>
  </header>
  {!proofReady?<p className="text-sm text-slate-600">{tr("Save the final refill photo above. Analysis starts automatically.","احفظ صورة التعبئة النهائية أعلاه ليبدأ التحليل تلقائياً.")}</p>:null}
  {busy?<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-emerald-950">{tr("Checking saved proof, products and live XY…","جارٍ فحص الصورة المحفوظة والمنتجات وXY المباشر…")}</p>:null}
  {proofReady&&!busy&&status?.configured===false?<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{tr("AI connection unavailable. Perform the ordinary physical machine review.","اتصال الذكاء الاصطناعي غير متاح. نفّذ الفحص الفعلي المعتاد للماكينة.")}</p>:null}
  {proofReady&&!busy&&audit?.failed?<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{audit.failureCode==="PHOTO_AI_ACCESS_REQUIRED"?tr("AI credential was rejected. Ask management to restore the server connection; no photo was analyzed.","رُفض مفتاح اتصال الذكاء الاصطناعي. راجع الإدارة لإصلاح الاتصال؛ لم تُحلّل الصورة."):audit.failureCode==="PHOTO_AI_ACCOUNT_VERIFICATION_REQUIRED"?tr("AI provider account requires verification. Ask management.","حساب مزود الذكاء الاصطناعي يحتاج إلى تحقق. راجع الإدارة."):audit.failureCode==="PHOTO_AI_CREDITS_REQUIRED"?tr("AI provider credits or budget require attention.","رصيد أو ميزانية الذكاء الاصطناعي تحتاج للمراجعة."):tr("The previous inspection did not complete. Physical verification is still available.","لم يكتمل الفحص السابق. الفحص الفعلي لا يزال متاحاً.")}</p>:null}
  {proofReady&&!busy&&audit?.pending?<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{tr("Analysis was submitted; its result is not yet available. Refresh status rather than sending a duplicate. Manual verification remains available.","تم إرسال التحليل ولم تظهر النتيجة بعد. حدّث الحالة بدلاً من تكرار الطلب. الفحص اليدوي متاح.")}</p>:null}
  {proofReady&&!busy&&!inspection?<div className="flex flex-wrap gap-2">
   <button className="btn-secondary min-h-11" type="button" disabled={working||disabled} onClick={()=>void requestAnalysis(false,false)}>{tr("Refresh status","تحديث الحالة")}</button>
   {status?.configured&&status.proofPath&&!audit?.pending&&(audit?.attempts??0)<2?<button className="btn-primary min-h-11" type="button" disabled={working||disabled} onClick={()=>void requestAnalysis(true,true)}>{tr("Retry analysis","إعادة محاولة التحليل")}</button>:null}
  </div>:null}
  {error?<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>:null}
  {inspection?<div className="space-y-3" aria-live="polite">
   <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
    <div className="rounded-lg border border-rose-200 bg-rose-50 p-3"><p className="text-xs font-medium text-rose-900">{tr("Corrections to approve","تصحيحات للاعتماد")}</p><strong className="text-xl tabular-nums text-rose-950">{actionable.length}</strong></div>
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-medium text-amber-900">{tr("Manual review","فحص يدوي")}</p><strong className="text-xl tabular-nums text-amber-950">{manualReview.length}</strong></div>
    <div className="col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-1"><p className="text-xs font-medium text-slate-600">{tr("Possible matches / verified corrections","مطابقة محتملة / تصحيحات مؤكدة")}</p><strong className="text-xl tabular-nums text-slate-900">{reviewed.length}</strong></div>
   </div>
   {inspection.referenceCoverage?<p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-700">{tr("Reference images included","الصور المرجعية المستخدمة")}: <bdi>{inspection.referenceCoverage.imagesIncluded}/{inspection.referenceCoverage.catalogProducts}</bdi> · {tr("Distinct references","صور مميزة")}: <bdi>{inspection.referenceCoverage.uniqueImages}</bdi> · {tr("Missing or ambiguous","ناقصة أو متشابهة")}: <bdi>{inspection.referenceCoverage.missingOrAmbiguous}</bdi>. {tr("Image-based suggestions still require a physical check.","لا تزال الاقتراحات تتطلب فحصاً فعلياً.")}</p>:<p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{tr("Older text-only inspection. Use manual review.","فحص قديم يعتمد على الأسماء فقط. استخدم الفحص اليدوي.")}</p>}
   {inspection.photoQuality!=="good"?<p className="rounded-lg bg-amber-50 p-2 text-xs font-medium text-amber-950">{tr("Photo is partial or unclear. Check the affected selections manually.","الصورة جزئية أو غير واضحة. افحص الخانات المعنية يدوياً.")}</p>:null}
   {actionable.length>0?<div className="space-y-2">
    <h3 className="font-semibold text-slate-900">{tr("Product corrections","تصحيحات المنتجات")} · <bdi>{actionable.length}</bdi></h3>
    <p className="text-xs leading-5 text-slate-600">{tr("Check each lane before approving. The photo cannot confirm the entire physical stock count.","راجع كل خانة قبل الاعتماد. لا تؤكد الصورة كامل الكمية الفعلية.")}</p>
    {actionable.map(renderSelection)}
   </div>:null}
   {uncertainWrites.length>0?<div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-950">
    <p className="font-semibold">{tr("XY correction not verified","تصحيح XY غير مؤكد")} · <bdi>{uncertainWrites.map(row=>row.slotCode).join(", ")}</bdi></p>
    <p className="mt-1 leading-5">{tr("Do not repeat these commands. Keep affected lanes disabled until the machine is checked and management is notified.","لا تكرر هذه الأوامر. أبقِ الخانات المعنية معطلة إلى حين فحص الماكينة وإبلاغ الإدارة.")}</p>
   </div>:null}
   {manualReview.length>0?<details className="workspace-disclosure border-amber-200">
    <summary><span className="min-w-0"><span className="block font-semibold text-amber-950">{tr("Manual review needed","تحتاج فحصاً يدوياً")} · <bdi>{manualReview.length}</bdi></span><span className="mt-1 block text-xs text-slate-600">{tr("Unidentified, uncertain or unverified selections","خانات غير معروفة أو غير مؤكدة")}</span></span></summary>
    <div className="workspace-disclosure-body space-y-2">{manualReview.map(renderSelection)}</div>
   </details>:null}
   {unresolved.length>0&&!audit?.deferred?<div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
    <strong className="text-sm">{tr("Review remaining selections","مراجعة الخانات المتبقية")}: {unresolved.length}</strong>
    <p className="text-sm">{tr("Record what you corrected manually, why an AI suggestion was wrong, or which issue needs management review. Unidentified products are not verified matches.","سجّل ما صححته يدوياً أو سبب عدم صحة الاقتراح أو ما يحتاج مراجعة الإدارة. المنتجات غير المعروفة ليست مطابقة مؤكدة.")}</p>
    <textarea className="field-input w-full" rows={3} maxLength={500} value={reviewReason} disabled={working||disabled} onChange={e=>setReviewReason(e.target.value)} placeholder={tr("Reason / actions taken (min. 10 characters)","السبب / الإجراء المتخذ (10 أحرف على الأقل)")}/>
    <button type="button" className="btn-secondary min-h-12 w-full" disabled={working||disabled||reviewReason.trim().length<10} onClick={()=>void defer()}>{tr("Save remaining issues for management","حفظ المتبقي لمراجعة الإدارة")}</button>
   </div>:null}
   {reviewed.length>0?<details className="workspace-disclosure"><summary><span className="text-sm font-semibold">{tr("Possible matches and verified corrections","المطابقات المحتملة والتصحيحات المؤكدة")} · <bdi>{reviewed.length}</bdi></span></summary><div className="workspace-disclosure-body space-y-2">{reviewed.map(renderSelection)}</div></details>:null}
   <details className="workspace-disclosure"><summary><span className="text-xs font-medium text-slate-600">{tr("Inspection details","تفاصيل الفحص")}</span></summary><div className="workspace-disclosure-body text-xs text-slate-600">{tr("Photo quality","جودة الصورة")}: {inspection.photoQuality} · XY: {new Date(inspection.xyReadAt).toLocaleString(ar?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli"})} · {tr("Rejected detections","نتائج مرفوضة")}: {inspection.rejected}</div></details>
   {audit?.deferred?<p className="rounded-lg bg-amber-50 p-3 text-sm font-semibold text-amber-950">{tr("Remaining review recorded for management. Finish the independent final machine check.","تم تسجيل المتبقي للإدارة. أكمل الفحص النهائي المستقل للماكينة.")}</p>:null}
   {unresolved.length===0?<p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950">{tr("No unresolved photo detections. The independent final quantity and price check is still required.","لا توجد نتائج صور معلقة. لا يزال الفحص النهائي المستقل للكميات والأسعار مطلوباً.")}</p>:null}
  </div>:null}
 </section>;
}
