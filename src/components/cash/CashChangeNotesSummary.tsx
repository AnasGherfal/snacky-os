import { cashChangeNotesComparison, type CashChangeNotes } from "@/lib/banknote-topup";

export function CashChangeNotesSummary({notes,counted=null,xy=null,locale="en"}:{notes:CashChangeNotes|null|undefined;counted?:number|null;xy?:number|null;locale?:string}){
 const t=(en:string,ar:string)=>locale==="ar"?ar:en;
 const money=(v:number)=>v.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" LYD";
 const comparison=cashChangeNotesComparison(counted,xy,notes);
 return <section className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-slate-900" data-testid="cash-change-notes-summary">
   <h3 className="font-semibold">{t("1-LYD notes inserted for change","أوراق الدينار المضافة للفكة")}</h3>
   {notes===undefined?<p className="mt-1 text-xs text-amber-900">{t("Change declaration unavailable. Retry to verify; no adjustment assumed.","تعذر تحميل إقرار الفكة. أعد المحاولة للتحقق؛ لم يُفترض أي تعديل.")}</p>:!notes||notes.recordedStops===0?<p className="mt-1 text-xs text-slate-700">{t("Not recorded for this removal (not necessarily zero).","لم تُسجّل لهذا السحب (لا يعني ذلك صفراً).")}</p>:<>
   <dl className="mt-2 space-y-1">
     <div className="flex justify-between gap-2"><dt>{t("Declared notes added","إجمالي الفكة المصرح بها")}</dt><dd className="font-bold" dir="ltr">{money(notes.declaredAmount)}</dd></div>
     <div className="flex justify-between gap-2"><dt>{t("From this same cash bag","من نقد نفس الكيس")}</dt><dd className="font-semibold" dir="ltr">{money(notes.sameBagAmount)}</dd></div>
     {notes.otherFundsAmount>0?<div className="flex justify-between gap-2"><dt>{t("From other funds — no bag adjustment","من مصدر آخر — لا تعديل للكيس")}</dt><dd dir="ltr">{money(notes.otherFundsAmount)}</dd></div>:null}
     {notes.unlinkedAmount>0?<div className="flex justify-between gap-2 text-amber-900"><dt>{t("Unlinked source — review required","مصدر غير مرتبط — يحتاج مراجعة")}</dt><dd dir="ltr">{money(notes.unlinkedAmount)}</dd></div>:null}
   </dl>
   {notes.missingStops>0?<p className="mt-2 text-xs text-amber-900">{t("Some linked stops have no declaration; recorded subtotal only.","بعض المواقع المرتبطة بلا إقرار؛ هذا مجموع المسجل فقط.")}</p>:null}
   <p className="mt-2 text-xs text-slate-700">{t("Enter only the cash physically in the bag. Do not add the change notes to the amount you count.","أدخل فقط النقد الموجود فعلياً في الكيس. لا تضف أوراق الفكة إلى مبلغ العد.")}</p>
   {counted!==null&&Number.isFinite(counted)&&notes.sameBagAmount>0?<div className="mt-2 flex justify-between gap-2 border-t border-sky-200 pt-2"><span>{t("Count + declared same-bag notes (comparison only)","المعدود + فكة نفس الكيس (للمقارنة فقط)")}</span><strong dir="ltr">{money(counted+notes.sameBagAmount)}</strong></div>:null}
   {comparison&&notes.sameBagAmount>0?<dl className="mt-2 space-y-1 border-t border-sky-200 pt-2">
    <div className="flex justify-between gap-2"><dt>{t("Raw difference: count − XY","الفرق الخام: المعدود − XY")}</dt><dd dir="ltr">{money(comparison.rawCents/100)}</dd></div>
    <div className="flex justify-between gap-2"><dt>{t("Difference after declared change","الفرق بعد الفكة المصرح بها")}</dt><dd className="font-bold" dir="ltr">{money(comparison.adjustedCents/100)}</dd></div>
   </dl>:null}
   <p className="mt-2 text-xs text-slate-600">{t("Operator declaration, not independently verified. This does not change Finance or approve a shortage.","إقرار المشغل غير متحقق منه بشكل مستقل. لا يغيّر المالية ولا يعتمد عجزاً.")}</p>
   </>}
 </section>;
}
