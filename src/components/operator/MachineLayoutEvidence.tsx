"use client";
import type { XyLayoutEvidence } from "@/lib/xy-layout-evidence";

/** Evidence only: neither a vendor channel nor an old sale alone establishes
 * the physical layout. No writes, automatic assignments or inferred lanes. */
export function MachineLayoutEvidence({evidence,ar}:{evidence:XyLayoutEvidence;ar:boolean}){
  const tr=(en:string,arabic:string)=>ar?arabic:en;
  const important=evidence.review.filter(row=>row.previouslyConfigured||row.lastShipmentDate||row.state==="hidden_configured_conflict");
  const other=evidence.review.filter(row=>!important.includes(row));
  const render=(rows:XyLayoutEvidence["review"])=><div className="divide-y divide-slate-200">{rows.map(row=><div key={row.slotCode} className="py-2 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2"><bdi className="font-bold text-slate-950">{row.slotCode}</bdi><span className="font-semibold text-amber-900">{row.state==="missing_from_read"?tr("Not returned by XY","لم تظهر في قراءة XY"):row.state==="hidden_configured_conflict"?tr("Hidden but assigned in XY","مخفية لكنها معرّفة في XY"):tr("No product assigned in XY","لا يوجد منتج معرّف في XY")}</span></div>
    {row.lastShipmentDate?<p className="mt-1 text-xs text-slate-600">{tr("Last recorded successful vend","آخر عملية بيع ناجحة مسجلة")}: <bdi>{row.lastShipmentDate}</bdi></p>:null}
    {row.previouslyConfigured?<p className="mt-1 text-xs text-slate-600">{tr("Present in last configured XY snapshot","موجودة في آخر توزيع معرّف من XY")}</p>:null}
    {row.state!=="missing_from_read"?<p className="mt-1 text-xs text-slate-600">{tr("Raw XY quantity / capacity (not physically verified)","الكمية / السعة المبلغة من XY (غير مؤكدة فعلياً)")}: <bdi>{row.currentQty??"—"} / {row.capacity??"—"}</bdi></p>:null}
  </div>)}</div>;
  return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3" aria-label={tr("XY selection coverage","تغطية خانات XY")} dir={ar?"rtl":"ltr"}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold text-slate-950">{tr("Machine selection coverage","تغطية خانات الماكينة")}</h2><span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold"><bdi>{evidence.assignedCount}/{evidence.reportedCount}</bdi> {tr("assigned / reported","معرّفة / مبلغة")}</span></div>
    <p className="text-xs leading-5 text-slate-600">{tr("These are codes returned by this machine's XY data, not a generated sequence. A missing product assignment does not prove the physical lane is absent.","هذه أرقام من بيانات XY لهذه الماكينة وليست تسلسلاً مفترضاً. غياب تعريف المنتج لا يعني أن الخانة غير موجودة فعلياً.")}</p>
    {important.length?<div className="rounded-lg border border-amber-200 bg-amber-50 p-3"><p className="font-semibold text-amber-950">{tr("Selections needing physical review","خانات تحتاج مراجعة فعلية")} ({important.length})</p>{render(important)}</div>:null}
    {other.length?<details className="workspace-disclosure"><summary><span className="text-sm font-semibold">{tr("Other unverified XY channels","قنوات XY أخرى غير مؤكدة")} ({other.length})</span></summary><div className="workspace-disclosure-body">{render(other)}</div></details>:null}
    {evidence.confirmedAbsentCodes.length?<p className="text-xs text-slate-600">{tr("Previously recorded as physically absent by management","خانات سبق تسجيل عدم وجودها فعلياً بواسطة الإدارة")}: <bdi>{evidence.confirmedAbsentCodes.join(", ")}</bdi></p>:null}
    {evidence.shipmentLookup==="limited"||evidence.shipmentLookup==="unavailable"?<p className="text-xs text-amber-900">{tr("Historical shipment lookup is incomplete; no physical conclusion can be drawn from it.","سجل المبيعات السابقة غير مكتمل؛ لا يمكن استنتاج التوزيع الفعلي منه.")}</p>:null}
    {evidence.review.length?<p className="text-sm leading-6 text-slate-700">{tr("If a listed selection exists on the physical machine, check its code, product and capacity on the machine screen. Correct the machine configuration if necessary, then refresh XY. If the discrepancy remains, report it instead of guessing a product or stock quantity.","إذا كانت الخانة موجودة فعلياً، راجع رقمها ومنتجها وسعتها على شاشة الماكينة. صحح إعدادها عند الحاجة ثم حدّث XY. إذا استمر الاختلاف، أبلغ عنه بدلاً من تخمين المنتج أو الكمية.")}</p>:null}
  </section>;
}
