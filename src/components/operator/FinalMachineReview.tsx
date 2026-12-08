"use client";
import {useState} from "react";
import {groupMachineLayoutRows} from "@/lib/xy-machine-layout-groups";
import {normalizeFinalXySelections,findFilledProductShortfalls,type FinalXyReviewDecision,type FinalXySelection} from "@/lib/operator-xy-final-review";
type Row=FinalXySelection&{productName:string;productId:string|null};
type FilledProduct={productId:string;productName:string;quantity:number};
export function FinalMachineReview({routeId,stopId,locale,filledProducts,unsaved,disabled,onDecision}:{routeId:string;stopId:string;locale:"en"|"ar";filledProducts:FilledProduct[];unsaved:boolean;disabled:boolean;onDecision:(decision:FinalXyReviewDecision|null)=>void}){
 const ar=locale==="ar",tr=(en:string,arabic:string)=>ar?arabic:en;
 const [rows,setRows]=useState<Row[]>([]),[checked,setChecked]=useState<number[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(""),[exception,setException]=useState(""),[reviewed,setReviewed]=useState(false);
 const [repair,setRepair]=useState<Record<string,{slotCode:string;qty:string;price:string;confirmed:boolean}>>({});
 const [repairing,setRepairing]=useState(false);
 const [exceptionRecorded,setExceptionRecorded]=useState(false);
 const [observedPeaks,setObservedPeaks]=useState<Record<string,number>>({});
 const [fetchedAt,setFetchedAt]=useState<string|null>(null);
 const [repairMessage,setRepairMessage]=useState("");
 const shelves=groupMachineLayoutRows(rows).filter(row=>row.slots.length>0);
 const shortfalls=rows.length?findFilledProductShortfalls(filledProducts,rows,observedPeaks):[];
 async function read(){
  setBusy(true);setError("");setRows([]);setObservedPeaks({});setFetchedAt(null);setChecked([]);setReviewed(false);setException("");setExceptionRecorded(false);onDecision(null);
  const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),20000);
  try{
   async function fetchReview(){
    const response=await fetch(`/api/operator/routes/${routeId}/stops/${stopId}/xy-live-layout`,{cache:"no-store",signal:controller.signal});
    const payload=await response.json();if(!response.ok||payload.ok!==true||payload.source!=="xy_live")throw Error(payload.error||tr("XY unavailable.","تعذر الاتصال بـ XY."));
    return payload;
   }
   let payload=await fetchReview();
   // A screen-side change can reach the vendor cloud slightly after the first
   // read. Retry once without overwriting the actual machine or its quantities.
   if(Array.isArray(payload.slots)&&findFilledProductShortfalls(filledProducts,payload.slots,payload.observedPeaks??{}).length){
    await new Promise(resolve=>setTimeout(resolve,1500));
    payload=await fetchReview();
   }
   setObservedPeaks(payload.observedPeaks??{});
   setFetchedAt(typeof payload.fetchedAt==="string"?payload.fetchedAt:null);
   const finalReview=payload.finalReview;
   if(!finalReview||!Array.isArray(finalReview.rows)||!Array.isArray(finalReview.problems)||!Array.isArray(finalReview.expectedCodes))throw Error(tr("Refresh Snacky OS to load the current machine verification service.","حدّث سناكي لتحميل خدمة التحقق الحالية."));
   const normalized=normalizeFinalXySelections(finalReview.rows);
   const codes=new Set(normalized.rows.map(row=>row.slotCode));
   const missing=finalReview.expectedCodes.filter((code:string)=>!codes.has(code));
   if(finalReview.problems.length||normalized.problems.length||missing.length||!normalized.rows.length){
    const details=[...finalReview.problems,...normalized.problems,...missing].slice(0,5);
    const localized=details.map((detail:string)=>ar?detail.replace("Previously absent selection now assigned: ","خانة غير موجودة فعلياً ظهرت في XY: ").replace("Missing configured selection ","خانة مفقودة من قراءة XY: ").replace("Configured selection has no product identity: ","خانة دون منتج معروف: "):detail);
    setError(tr("Incomplete XY layout: review the visible quantities below; unresolved layout errors require an exception.","قراءة خانات XY غير مكتملة. راجع الكميات الظاهرة أدناه؛ إذا تعذر حل اختلاف الخانات، سجّل استثناء.")+" "+localized.join(" · "));
   }
   const products=new Map<string,{productName:string;productId:string|null}>((payload.slots as {slotCode:string;productName:string;productId:string|null}[]).map(row=>[String(row.slotCode).padStart(3,"0"),row]));
   setRows(normalized.rows.map(row=>({...row,productId:products.get(row.slotCode)?.productId??null,productName:products.get(row.slotCode)?.productName||row.vmsProductId||tr("Unassigned","غير مخصصة")})));
  }catch(cause){setError(cause instanceof Error?cause.message:tr("XY read failed.","فشلت قراءة XY."));}
  finally{clearTimeout(timeout);setBusy(false);}
 }
 async function repairProduct(productId:string){
  const edit=repair[productId],lane=rows.find(r=>r.slotCode===edit?.slotCode);
  if(!edit?.confirmed||!lane||!edit.qty.trim()||!edit.price.trim()||!Number.isSafeInteger(Number(edit.qty))||Number(edit.qty)<0||Number(edit.qty)>lane.capacity||!Number.isFinite(Number(edit.price))||Number(edit.price)<=0)return;
  setRepairing(true);setRepairMessage("");setExceptionRecorded(false);onDecision(null);setChecked([]);
  try{
   const response=await fetch(`/api/operator/routes/${routeId}/stops/${stopId}/${lane.productId===productId?"xy-final-quantities":"xy-slot-product"}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(lane.productId===productId?{selections:[{slotCode:lane.slotCode,expectedVmsProductId:lane.vmsProductId,finalQty:Number(edit.qty),priceLyd:Number(edit.price)}],applyImmediately:true}:{slotCode:lane.slotCode,productId,expectedVmsProductId:lane.vmsProductId,actualSlotQty:Number(edit.qty),priceLyd:Number(edit.price),queueOnOffline:true})});
   const result=await response.json();
   if(!response.ok||!(result.success===true||result.ok===true))throw Error(result.error||tr("Could not save correction.","تعذر حفظ التصحيح."));
   setRepairMessage(tr("Correction saved. Checking XY again; pending is not verified.","تم حفظ التصحيح. جارٍ إعادة قراءة XY؛ الحفظ المعلق لا يعني المطابقة."));
   setRepair(old=>{const next={...old};delete next[productId];return next;});
   await read();
  }catch(cause){setRepairMessage(cause instanceof Error?cause.message:String(cause));}
  finally{setRepairing(false);}
 }
 const allChecked=shelves.length>0&&shelves.every(row=>checked.includes(row.rowIndex));
 function confirm(){if(!allChecked||shortfalls.length||error||unsaved||busy||repairing||disabled)return;setExceptionRecorded(false);setReviewed(true);onDecision({kind:"readback",selections:rows.map(({slotCode,vmsProductId,currentQty,capacity,priceLyd})=>({slotCode,vmsProductId,currentQty,capacity,priceLyd}))});}
 return <section id="final-machine-review" className="scroll-mt-24 space-y-4 rounded-2xl border-2 border-emerald-200 bg-white p-4" dir={ar?"rtl":"ltr"}>
 <div><h2 className="text-lg font-bold text-slate-950">{tr("Final machine stock & price check","الفحص النهائي لكميات وأسعار الماكينة")}</h2><p className="mt-1 text-sm leading-6 text-slate-600">{tr("Finish filling and updating the machine's own screen first. Then read XY and compare each shelf with the real products, counts and prices. Do not enter the same quantities again.","بعد التعبئة وتحديث الكميات والأسعار من شاشة الماكينة، اقرأ XY وقارن كل رف بالمنتجات والكميات والأسعار الفعلية. لا داعي لإدخال الكميات مرتين.")}</p></div>
 {unsaved?<p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{tr("Save or correct unfinished phone selection edits before verifying the machine.","احفظ أو صحّح تعديلات الخانات المعلقة على الهاتف قبل التحقق من الماكينة.")}</p>:null}
 <button type="button" className="btn-primary min-h-12 w-full" disabled={busy||repairing||disabled} onClick={()=>void read()}>{busy?tr("Reading XY…","جارٍ قراءة XY…"):tr("Read final machine quantities & prices","قراءة الكميات والأسعار النهائية")}</button>
 {fetchedAt?<p className="text-xs text-slate-500">{tr("XY read at","آخر قراءة من XY")}: <bdi>{new Intl.DateTimeFormat("en-GB",{timeStyle:"medium",timeZone:"Africa/Tripoli"}).format(new Date(fetchedAt))}</bdi></p>:null}
 {error?<p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{error}</p>:null}
 {rows.length>0?<div className="space-y-3">{shortfalls.length>0?<div role="alert" className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"><p className="font-bold">{tr("Possible forgotten stock updates","احتمال نسيان تحديث الكميات")}</p><p>{tr("XY currently has less stock than the recorded refill and available visit evidence does not explain the difference. Read again after the machine syncs. Correct a selection only if the physical count or product actually differs.","رصيد XY أقل من التعبئة المسجلة ولا تكفي قراءات الزيارة لتفسير الفرق. أعد القراءة بعد تحديث الماكينة. صحّح الخانة فقط عند وجود اختلاف فعلي في الصنف أو العدد.")}</p>{shortfalls.map(row=><div key={row.productId}>{filledProducts.find(p=>p.productId===row.productId)?.productName||row.productId}: {tr("Filled","تمت تعبئته")} <bdi>{row.filledQty}</bdi> · XY <bdi>{row.finalQty}</bdi>{rows.some(slot=>slot.productId===row.productId&&slot.currentQty===0)?<p className="mt-1 font-semibold">{tr("Check zero-stock selections: ","راجع الخانات المسجلة بكمية صفر: ")}<bdi>{rows.filter(slot=>slot.productId===row.productId&&slot.currentQty===0).map(slot=>slot.slotCode).join(" — ")}</bdi></p>:null}<div className="mt-3 space-y-2 rounded-lg border bg-white p-3">
 <label className="block font-semibold">{tr("Actual physical selection","رقم الخانة الفعلية")}<select className="field-input mt-1 w-full" disabled={repairing||busy||disabled||unsaved} value={repair[row.productId]?.slotCode??""} onChange={e=>{const slotCode=e.target.value;setRepair(old=>({...old,[row.productId]:{slotCode,qty:"",price:"",confirmed:false}}));}}><option value="">{tr("Choose selection","اختر الخانة")}</option>{rows.filter(s=>s.vmsProductId).map(s=><option key={s.slotCode} value={s.slotCode}>{s.slotCode} · {s.productName}</option>)}</select></label>
 {repair[row.productId]?.slotCode?<><label className="block">{tr("Actual final quantity","العدد النهائي الفعلي")}<input className="field-input w-full" type="number" min={0} step={1} value={repair[row.productId].qty} onChange={e=>setRepair(old=>({...old,[row.productId]:{...old[row.productId],qty:e.target.value,confirmed:false}}))}/></label><label className="block">{tr("Approved selling price (LYD)","سعر البيع المعتمد (د.ل)")}<input className="field-input w-full" type="number" min={0.01} step={0.01} value={repair[row.productId].price} onChange={e=>setRepair(old=>({...old,[row.productId]:{...old[row.productId],price:e.target.value,confirmed:false}}))}/></label><label className="flex gap-2"><input type="checkbox" checked={repair[row.productId].confirmed} onChange={e=>setRepair(old=>({...old,[row.productId]:{...old[row.productId],confirmed:e.target.checked}}))}/>{tr("I physically checked this exact product, quantity and price; no mixed products.","تأكدت فعلياً من الصنف والعدد والسعر في هذه الخانة، ولا توجد منتجات مختلطة.")}</label><button type="button" className="btn-primary w-full" disabled={repairing||busy||disabled||unsaved||!repair[row.productId].confirmed||!repair[row.productId].qty.trim()||!repair[row.productId].price.trim()} onClick={()=>void repairProduct(row.productId)}>{tr("Save correction and recheck XY","حفظ التصحيح وإعادة قراءة XY")}</button></>:null}
 </div></div>)}</div>:null}<p className="text-sm font-semibold">{tr("Shelves checked","الرفوف التي تمت مراجعتها")}: {checked.length}/{shelves.length}</p>{shelves.map(shelf=><article key={shelf.rowIndex} className="rounded-xl border p-3">
 <h3 className="font-semibold">{tr("Shelf","رف")} {shelf.rowIndex}</h3><div className="mt-2 divide-y">{shelf.slots.map(slot=><div key={slot.slotCode} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><bdi className="font-bold">{slot.slotCode}</bdi> · {slot.productName}</span><span className={slot.currentQty===0?"font-semibold text-amber-900":"font-semibold text-slate-900"}><bdi>{slot.currentQty}/{slot.capacity}</bdi> · <bdi>{slot.priceLyd===null?"—":slot.priceLyd.toFixed(2)+" LYD"}</bdi></span></div>)}</div>
 <label className="mt-2 flex min-h-12 items-center gap-3 rounded-lg bg-slate-50 p-3 text-sm font-semibold"><input type="checkbox" className="size-5" disabled={disabled} checked={checked.includes(shelf.rowIndex)} onChange={e=>{setReviewed(false);onDecision(null);setException("");setExceptionRecorded(false);setChecked(old=>e.target.checked?[...old.filter(n=>n!==shelf.rowIndex),shelf.rowIndex]:old.filter(n=>n!==shelf.rowIndex));}}/>{tr("Physical products, final quantities and prices match this shelf","المنتجات والكميات النهائية والأسعار الفعلية مطابقة لهذا الرف")}</label>
 </article>)}
 <button type="button" className="btn-primary w-full" disabled={!allChecked||shortfalls.length>0||Boolean(error)||unsaved||busy||repairing||disabled} onClick={confirm}>{reviewed?tr("Reviewed — rechecked on completion","تمت المراجعة — سيُعاد التحقق عند الإنهاء"):tr("Confirm final machine review","تأكيد مراجعة الماكينة النهائية")}</button></div>:null}
 {repairMessage?<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm">{repairMessage}</p>:null}
 {!busy&&!repairing?<details className="rounded-lg border border-amber-200 bg-amber-50 p-3"><summary className="cursor-pointer font-semibold text-amber-950">{tr("Cannot verify? Report an exception","تعذر التحقق؟ سجّل استثناء")}</summary><p className="mt-2 text-sm">{tr("If XY is unavailable or its data cannot be reconciled, explain the actual issue and finish the visit without certifying the quantities. Management must review the pending verification.","إذا تعذر الاتصال بـ XY أو مطابقة بياناته، اذكر المشكلة الفعلية وأنهِ الزيارة دون تأكيد الكميات. يبقى الفحص معلقاً لمراجعة الإدارة.")}</p><textarea className="field-input mt-2" maxLength={500} rows={2} value={exception} disabled={disabled} onChange={e=>{setException(e.target.value);setExceptionRecorded(false);onDecision(null);setReviewed(false);}} placeholder={tr("Reason and affected selections","السبب والخانات المتأثرة")}/><button type="button" className="btn-secondary mt-2 w-full" disabled={disabled||exception.trim().length<10} onClick={()=>{setReviewed(false);setExceptionRecorded(true);onDecision({kind:"exception",reason:exception.trim()});}}>{exceptionRecorded?tr("Exception recorded — finish the stop","تم تسجيل الاستثناء — أنهِ الموقع"):tr("Record unresolved issue for management","تسجيل مشكلة معلقة للإدارة")}</button>{exceptionRecorded?<p role="status" className="mt-2 text-sm text-amber-900">{tr("Final verification will remain pending for management.","سيبقى الفحص النهائي معلقاً لمراجعة الإدارة.")}</p>:null}</details>:null}
 </section>;
}
