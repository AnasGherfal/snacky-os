import Link from "next/link";
import { redirect } from "next/navigation";
import { ErrorState, PageHeader, SecondaryButton } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canViewFinancials, hasAnyRole } from "@/lib/authz";
import { getServerI18n } from "@/lib/i18n/server";
import { loadBanknoteTopupReport, type BanknoteDeclaration } from "@/lib/banknote-topup-report";
import { declaredSameBagCents } from "@/lib/banknote-topup";
import {
  buildCashRemovalReport, cashRemovalReportHref, groupCashRemovalRows, resolveCashRemovalRange,
  summarizeCashRemovalRows, type CashReportCollection, type CashReportParams, type CashReportRow, type ReportBoundary,
} from "@/lib/cash-removal-report";

export const dynamic = "force-dynamic";
const PATH="/cash-collections/report";
const chunkSize=400;
const maxRows=20000;
const money=(cents:number|null)=>cents===null?"—":(cents/100).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" LYD";
const signed=(cents:number|null)=>cents===null?"—":(cents>0?"+":"")+money(cents);
const tone=(n:number|null)=>n===null?"text-slate-500":n<0?"text-rose-700":n>0?"text-emerald-800":"text-slate-800";
type Tr=(en:string,ar:string)=>string;
function when(value:string|null,locale:string) {
  if(!value||!Number.isFinite(Date.parse(value)))return "—";
  return new Intl.DateTimeFormat(locale==="ar"?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli",dateStyle:"medium",timeStyle:"short"}).format(new Date(value));
}
function Metric({label,value,note,accent=""}:{label:string;value:string;note:string;accent?:string}) {
  return <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
    <div className="text-sm font-medium text-slate-600">{label}</div><div dir="ltr" className={"mt-2 break-words text-2xl font-bold tabular-nums sm:text-3xl "+accent}>{value}</div>
    <p className="mt-2 text-xs leading-5 text-slate-500">{note}</p>
  </div>;
}
function GroupSummary({title,description,groups,tr}:{title:string;description:string;groups:ReturnType<typeof groupCashRemovalRows>;tr:Tr}) {
  return <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
    <h2 className="text-lg font-bold text-slate-950">{title}</h2><p className="mb-4 mt-1 text-sm text-slate-600">{description}</p>
    <div className="space-y-2">
      {groups.map(g=><div key={g.key} className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] sm:items-center">
        <div className="min-w-0"><div className="break-words font-semibold">{g.label}</div><p className="text-xs text-slate-500">{g.paired}/{g.counted} {tr("counted pickups compared","سحوبات معدودة تمت مقارنتها")} · {g.records} {tr("records","سجل")}</p></div>
        <div><p className="text-xs text-slate-500">{tr("XY cash","نقد XY")}</p><p dir="ltr" className="text-sm font-semibold tabular-nums">{money(g.paired?g.xy:null)}</p></div>
        <div><p className="text-xs text-slate-500">{tr("Matched cash","النقد المطابق للفترات")}</p><p dir="ltr" className="text-sm font-semibold tabular-nums">{money(g.paired?g.pairedCash:null)}</p></div>
        <div><p className="text-xs text-slate-500">{tr("Net difference","صافي الفرق")}</p><p dir="ltr" className={"font-bold tabular-nums "+tone(g.paired?g.net:null)}>{signed(g.paired?g.net:null)}</p>{g.unmatchedCash>0?<p className="text-xs text-amber-800">{tr("Unpaired","دون مقارنة")}: {money(g.unmatchedCash)}</p>:null}</div>
      </div>)}
      {!groups.length?<p className="text-sm text-slate-500">{tr("No records in this period.","لا توجد سجلات في هذه الفترة.")}</p>:null}
    </div>
  </section>;
}
function RowCard({row,tr,locale,reportHref,canCompare,large,banknote,banknoteUnavailable}:{row:CashReportRow;tr:Tr;locale:string;reportHref:string;canCompare:boolean;large:boolean;banknote?:BanknoteDeclaration;banknoteUnavailable?:boolean}) {
  const status={paired:row.quality==="provisional"?tr("Provisional comparison","مقارنة مبدئية"):tr("Saved window","فترة محفوظة"),missing_xy:tr("XY not entered","لم يدخل XY"),stale_xy:tr("XY interval needs review","فترة XY تحتاج مراجعة"),uncounted:tr("Not counted","لم يتم العد"),grouped:tr("Multi-machine bag; no single comparison","كيس متعدد الماكينات دون مقارنة منفردة"),unlinked:tr("Machine link missing","ربط الماكينة مفقود")}[row.status];
  return <article className={"min-w-0 rounded-xl border p-4 "+(large&&row.difference!==null&&row.difference<0?"border-rose-200 bg-rose-50/40":large?"border-emerald-200 bg-emerald-50/40":"border-slate-200 bg-white")}>
    <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h3 className="break-words font-bold text-slate-950">{row.machine}</h3>
      <p className="mt-1 text-xs text-slate-600">{tr("Removal","السحب")}: {when(row.removedAt,locale)}{row.timeApproximate?" · "+tr("approximate time","وقت تقريبي"):""}</p>
      <p className="mt-1 text-sm">{tr("Collector","المحصل")}: <strong>{row.operator}</strong> · {tr("Counted by","العد بواسطة")}: {row.counter}</p>
    </div><span className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600">{status}</span></div>
    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
      <div><p className="text-xs text-slate-500">{tr("XY cash","نقد XY")}</p><p dir="ltr" className="font-semibold tabular-nums">{money(row.xy)}</p></div>
      <div><p className="text-xs text-slate-500">{tr("Counted","المعدود")}</p><p dir="ltr" className="font-semibold tabular-nums">{money(row.cash)}</p></div>
      <div className="col-span-2 sm:col-span-1"><p className="text-xs text-slate-500">{tr("Counted − XY","المعدود − XY")}</p><p dir="ltr" className={"text-lg font-bold tabular-nums "+tone(row.difference)}>{signed(row.difference)}</p></div>
    </div>
    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap justify-between gap-2"><span>{tr("1 LYD notes added for change","أوراق الدينار المضافة للفكة")}</span><strong>{banknoteUnavailable ? tr("Unavailable","غير متاح") : banknote ? money(banknote.value.amount*100) : tr("Not recorded","غير مسجل")}</strong></div>
      {banknote ? <p className="mt-1 text-xs text-slate-600">{tr("Reported by","أبلغ عنه")}: {banknote.recorder} · {banknote.value.source==="collected_cash"?tr("From collected cash","من الكاش المسحوب"):banknote.value.source==="other_funds"?tr("Other funds","من مصدر آخر"):tr("None added","لم تتم إضافة فكة")}</p> : null}
      {banknote && row.difference!==null && declaredSameBagCents(banknote.value,banknote.collectionId,row.id)>0 ? <p className="mt-2 text-xs text-slate-700">{tr("Difference after declared same-bag allocation (review only)","الفرق بعد الفكة المبلغ عنها من نفس الكيس (للمراجعة فقط)")}: <strong dir="ltr">{signed(row.difference+declaredSameBagCents(banknote.value,banknote.collectionId,row.id))}</strong></p>:null}
    </div>
    <p className="mt-3 text-xs leading-5 text-slate-600">{tr("XY pickup window","فترة التحصيل في XY")}: {when(row.startAt,locale)} → {when(row.endAt,locale)}</p>
    <div className="mt-3 flex flex-wrap gap-3 text-sm font-semibold">
      <Link className="link-secondary" href={"/cash-collections/"+row.id+"?"+new URLSearchParams({return_to:reportHref})}>{tr("Photos & original record","الصور والسجل الأصلي")}</Link>
      {canCompare && row.cash!==null && !["grouped","unlinked"].includes(row.status)?<Link className="link-secondary" href={"/cash-collections/compare?collection="+row.id}>{tr("Review XY","مراجعة XY")}</Link>:null}
    </div>
  </article>;
}
export default async function CashRemovalReportPage({searchParams}:{searchParams:Promise<CashReportParams>}) {
  const profile=await getCurrentProfile();
  const context=profile?{id:profile.id,role:profile.role,roles:profile.roles,teamMemberId:profile.team_member_id,activeStatus:profile.active_status,canAddProducts:profile.can_add_products}:null;
  if(!profile||profile.active_status!=="active"||!canViewFinancials(context))redirect("/unauthorized");
  const {locale}=await getServerI18n();
  const tr:Tr=(en,ar)=>locale==="ar"?ar:en;
  const range=resolveCashRemovalRange(await searchParams);
  const {values}=range;
  const reportHref=cashRemovalReportHref(values);
  const canCompare=hasAnyRole(context,["owner","admin"]);
  const db=await getAuthenticatedSupabaseServerClient();
  if(!db)return <ErrorState title={tr("Report unavailable","التقرير غير متاح")} body={tr("The authenticated cash ledger is unavailable.","تعذر الاتصال بسجل النقدية المصرح به.")}/>;
  const collections:CashReportCollection[]=[];
  const boundaries:ReportBoundary[]=[];
  let rows:CashReportRow[]=[];
  let readError=false;
  if(range.valid && range.from && range.toExclusive){
    try{
      // Fetch only the selected removals, then read earlier history until the
      // immediate predecessor for each machine is found. Never truncate totals.
      const from=range.from,to=range.toExclusive;
      for(let offset=0;;offset+=chunkSize){
        if(offset>=maxRows)throw new Error("Report range too large");
        const {data,error}=await db.from("cash_collections")
          .select("id,collected_at,counted_at,actual_cash_collected,custody_status,voided_at,machine_id,operator_id,counted_by,notes,machine:machines(id,name,machine_code),operator:team_members!cash_collections_operator_id_fkey(id,full_name),counter:team_members!cash_collections_counted_by_fkey(id,full_name),machine_links:cash_collection_machines(machine_id,counted_amount_lyd,expectation_metadata,machine:machines(id,name,machine_code))")
          .is("voided_at",null).neq("custody_status","voided").gte("collected_at",from).lt("collected_at",to)
          .order("collected_at",{ascending:true}).order("id",{ascending:true}).range(offset,offset+chunkSize-1);
        if(error)throw error;
        const part=(data??[]) as unknown as CashReportCollection[];collections.push(...part);
        if(part.length<chunkSize)break;
      }
      const needed=new Set(collections.flatMap(c=>(c.machine_links??[]).map(l=>l.machine_id)));
      const foundMachines=new Set<string>();
      for(let offset=0;foundMachines.size<needed.size;offset+=chunkSize){
        if(offset>=maxRows)throw new Error("Earlier cash history incomplete");
        const {data,error}=await db.from("cash_collections")
          .select("id,collected_at,machine_links:cash_collection_machines(machine_id)")
          .is("voided_at",null).neq("custody_status","voided").lt("collected_at",from)
          .order("collected_at",{ascending:false}).order("id",{ascending:false}).range(offset,offset+chunkSize-1);
        if(error)throw error;
        const part=(data??[]) as unknown as ReportBoundary[];
        for(const r of part){
          const matched=(r.machine_links??[]).filter(l=>needed.has(l.machine_id)&&!foundMachines.has(l.machine_id));
          if(matched.length){boundaries.push({...r,machine_links:matched});for(const l of matched)foundMachines.add(l.machine_id);}
        }
        if(part.length<chunkSize)break;
      }
      rows=buildCashRemovalReport(collections,boundaries);
    }catch(e){console.error("[cash-removal-report] Read/validation failed",e instanceof Error?e.name:"query");readError=true;}
  }
  let banknoteUnavailable=false;
  let banknoteReport:{declarations:BanknoteDeclaration[];byCollection:Map<string,BanknoteDeclaration>}={declarations:[],byCollection:new Map()};
  if(range.valid && range.from && range.toExclusive && !readError){
    try{banknoteReport=await loadBanknoteTopupReport(rows.map(r=>r.id),range.from,range.toExclusive);}
    catch{banknoteUnavailable=true;}
  }
  const s=summarizeCashRemovalRows(rows);
  const banknoteDeclared=banknoteReport.declarations.reduce((total,r)=>total+r.value.amount*100,0);
  const pairedAllocation=rows.reduce((total,row)=>{
    const d=banknoteReport.byCollection.get(row.id);
    return total+(row.difference!==null&&d?declaredSameBagCents(d.value,d.collectionId,row.id):0);
  },0);
  const big=rows.filter(r=>r.difference!==null&&Math.abs(r.difference)>=range.threshold).sort((a,b)=>Math.abs(b.difference??0)-Math.abs(a.difference??0));
  const unmatched=rows.filter(r=>r.status!=="paired");
  const details=[...rows].sort((a,b)=>Math.abs(b.difference??0)-Math.abs(a.difference??0)||b.removedAt.localeCompare(a.removedAt));
  const groupsMachine=groupCashRemovalRows(rows,"machine"),groupsOperator=groupCashRemovalRows(rows,"operator");
  const maxBar=Math.max(s.xy,s.pairedCash,1);
  const coverage=s.counted?100*s.paired/s.counted:0;
  return <main dir={locale==="ar"?"rtl":"ltr"} className="space-y-5">
    <PageHeader title={tr("Cash closing & XY reconciliation","إقفال النقدية ومطابقة XY")} subtitle={tr("Review saved cash sales by actual removal interval, including the first-day closing collections.","راجع مبيعات النقد المحفوظة حسب فترات السحب الفعلية، بما فيها سحوبات يوم الإقفال التالي.")} action={<div className="flex flex-wrap gap-2"><SecondaryButton href="/cash-collections/count">{tr("Count cash","عد النقد")}</SecondaryButton><SecondaryButton href="/cash-collections">{tr("Cash custody","عهدة النقد")}</SecondaryButton></div>}/>
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold text-slate-950">{tr("Cash-removal period","فترة سحب النقد")}</h2><p className="mt-1 text-xs text-slate-600">{tr("Libya time · end minute inclusive · removal date, not counting date","توقيت ليبيا · دقيقة النهاية مشمولة · حسب تاريخ السحب لا العد")}</p></div><div className="flex flex-wrap gap-2">
        <Link className="btn-secondary" href={cashRemovalReportHref({...range.previous,threshold:values.threshold})}>{tr("Previous month + closing day","الشهر السابق + يوم الإقفال")}</Link>
        <Link className="btn-secondary" href={cashRemovalReportHref({...range.current,threshold:values.threshold})}>{tr("This month","هذا الشهر")}</Link>
      </div></div>
      <form action={PATH} method="get" className="mt-4 space-y-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="min-w-0 rounded-xl bg-slate-50 p-3"><h3 className="mb-2 text-sm font-semibold">{tr("From · inclusive","من · مشمول")}</h3><div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] gap-2"><label className="min-w-0 text-xs">{tr("Start date","تاريخ البداية")}<input className="field-input mt-1 w-full min-w-0" type="date" name="from_date" defaultValue={values.from_date} required/></label><label className="min-w-0 text-xs">{tr("Time","الوقت")}<input className="field-input mt-1 w-full min-w-0" type="time" name="from_time" defaultValue={values.from_time} required/></label></div></div>
          <div className="min-w-0 rounded-xl bg-slate-50 p-3"><h3 className="mb-2 text-sm font-semibold">{tr("Through · closing cutoff","إلى · وقت الإقفال")}</h3><div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] gap-2"><label className="min-w-0 text-xs">{tr("End date","تاريخ النهاية")}<input className="field-input mt-1 w-full min-w-0" type="date" name="to_date" defaultValue={values.to_date} required/></label><label className="min-w-0 text-xs">{tr("Time","الوقت")}<input className="field-input mt-1 w-full min-w-0" type="time" name="to_time" defaultValue={values.to_time} required/></label></div></div>
        </div>
        <div className="flex flex-wrap items-end gap-3"><label className="min-w-0 flex-1 text-sm font-medium">{tr("Flag absolute differences of at least (LYD)","إظهار الفروقات المطلقة من (د.ل)")}<input className="field-input mt-1 w-full" name="threshold" type="number" min="0.01" max="9999999" step="0.01" defaultValue={values.threshold} required/></label><button type="submit" className="btn-primary">{tr("Apply period","عرض الفترة")}</button></div>
      </form>
    </section>
    {!range.valid?<ErrorState title={tr("Invalid period","الفترة غير صحيحة")} body={tr("Enter valid dates, times and a positive review threshold. Start must precede end.","أدخل تواريخ وأوقات صحيحة وحد مراجعة موجب، والبداية قبل النهاية.")}/>:readError?<ErrorState title={tr("Report could not be completed","تعذر إكمال التقرير")} body={tr("The full removal history could not be verified. No partial totals are displayed; try a smaller period or retry.","تعذر التحقق من سجل السحوبات بالكامل. لم تعرض إجماليات جزئية؛ أعد المحاولة أو اختر فترة أصغر.")}/>:<>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label={tr("All counted cash","إجمالي النقد المعدود")} value={money(s.totalCash)} note={tr("Physical counts in selected removals","العد الفعلي للسحوبات المحددة")+" · "+s.counted+" / "+s.records}/>
        <Metric label={tr("Saved XY cash sales","مبيعات XY النقدية المحفوظة")} value={money(s.paired?s.xy:null)} note={tr("Only matching pickup windows · no card sales","الفترات المطابقة فقط · دون البطاقات")}/>
        <Metric label={tr("Cash for the same XY windows","النقد للفترات المطابقة نفسها")} value={money(s.paired?s.pairedCash:null)} note={tr("Like-for-like physical count","العد الفعلي للفترات نفسها")+" · "+s.paired}/>
        <Metric label={tr("Net difference","صافي الفرق")} value={signed(s.paired?s.net:null)} accent={tone(s.paired?s.net:null)} note={s.recovery===null?tr("No comparable nonzero XY total","لا يوجد إجمالي XY موجب قابل للمقارنة"):s.recovery.toFixed(2)+"% "+tr("recovery on paired windows","نسبة التحصيل للفترات المطابقة")}/>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-bold text-slate-950">{tr("How differences offset","كيف تتعادل الفروقات")}</h2>
          <p className="mt-1 text-sm text-slate-600">{tr("Net = total counted minus total XY across matched pickups.","الصافي = مجموع المعدود ناقص مجموع XY للسحوبات المطابقة.")}</p>
          <div className="mt-5 space-y-4">
            {[{label:tr("XY cash sales","مبيعات XY النقدية"),v:s.xy,style:"bg-slate-500"},{label:tr("Matched cash counted","النقد المعدود المطابق"),v:s.pairedCash,style:"bg-emerald-600"}].map(b=><div key={b.label}><div className="flex flex-wrap justify-between gap-2 text-sm"><span>{b.label}</span><strong dir="ltr" className="tabular-nums">{money(s.paired?b.v:null)}</strong></div><div className="mt-2 h-3 overflow-hidden rounded-full bg-slate-100"><div className={"h-full rounded-full "+b.style} style={{width:(100*b.v/maxBar)+"%"}}/></div></div>)}
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3"><div className="rounded-xl bg-rose-50 p-3"><p className="text-xs text-rose-800">{tr("Gross shortfalls","إجمالي الفروقات السالبة")}</p><strong dir="ltr" className="text-lg text-rose-800">{money(s.paired?s.shortages:null)}</strong></div><div className="rounded-xl bg-emerald-50 p-3"><p className="text-xs text-emerald-900">{tr("Gross overages","إجمالي الفروقات الموجبة")}</p><strong dir="ltr" className="text-lg text-emerald-900">{money(s.paired?s.overages:null)}</strong></div><div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-600">{tr("Net after offsets","الصافي بعد التعادل")}</p><strong dir="ltr" className={"text-lg "+tone(s.paired?s.net:null)}>{signed(s.paired?s.net:null)}</strong></div></div>
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-bold text-slate-950">{tr("Comparison coverage","تغطية المقارنات")}</h2>
          <div className="mt-3 flex items-baseline justify-between gap-2"><strong className="text-3xl tabular-nums">{s.counted?coverage.toFixed(1)+"%":"—"}</strong><span className="text-sm text-slate-600">{s.paired}/{s.counted} {tr("counted pickups","سحوبات معدودة")}</span></div>
          <div className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-600" style={{width:coverage+"%"}}/></div>
          <div className="mt-4 space-y-2 text-sm"><div className="flex justify-between gap-2"><span>{tr("Counted cash without matching XY","نقد معدود دون XY مطابق")}</span><strong dir="ltr">{money(s.unmatchedCash)}</strong></div><div className="flex justify-between gap-2"><span>{tr("Uncounted removals","سحوبات غير معدودة")}</span><strong>{s.uncounted}</strong></div><div className="flex justify-between gap-2"><span>{tr("Provisional comparisons","مقارنات مبدئية")}</span><strong>{s.provisional}/{s.paired}</strong></div></div>
          <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-950">{tr("Missing or stale XY windows are excluded from the net. Owner-entered comparisons can be provisional; a difference is not proof of loss or operator fault. Historical placeholder times may affect a precise cutoff.","تستبعد فترات XY الناقصة أو القديمة من الصافي. قد تكون المقارنات المدخلة مبدئية؛ الفرق لا يثبت فقدان النقد أو مسؤولية المحصل. قد تؤثر أوقات السحب التقريبية في حدود الإقفال الدقيقة.")}</p>
        </section>
      </div>
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="text-lg font-bold">{tr("Banknote change declarations","سجل أوراق الدينار للفكة")}</h2>
        <p className="mt-1 text-sm text-slate-600">{tr("Operator-reported additions, including zero; not live XY balance or verified cash clearance. Unrecorded is not zero.","إضافات أبلغ عنها المشغل، بما فيها الصفر؛ ليست رصيد XY مباشراً أو إثباتاً لتفريغ النقد. غير مسجل لا يعني صفراً.")}</p>
        {banknoteUnavailable?<p role="alert" className="mt-3 text-sm text-rose-700">{tr("Banknote records could not be loaded; no allocation is assumed.","تعذر تحميل سجل الفكة؛ لا يفترض أي مبلغ.")}</p>:<>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Metric label={tr("Declared additions","إجمالي الإضافات المبلغ عنها")} value={money(banknoteDeclared)} note={tr("Selected recording period plus linked removals","فترة التسجيل المحددة والسحوبات المرتبطة")}/>
            <Metric label={tr("Removals with a declaration","سحوبات لها سجل فكة")} value={banknoteReport.byCollection.size+" / "+rows.length} note={tr("Explicit zero counts as recorded","الصفر الصريح يعد مسجلاً")}/>
            <Metric label={tr("Same-bag allocation","فكة من نفس الكيس")} value={money(pairedAllocation)} note={tr("Linked and compared bags only · review, not a ledger correction","الأكياس المرتبطة والمقارنة فقط · للمراجعة لا لتعديل المالية")}/>
          </div>
          <p className="mt-3 text-sm">{tr("Raw net difference","صافي الفرق الأصلي")}: <strong dir="ltr">{signed(s.paired?s.net:null)}</strong> · {tr("After declared same-bag allocations (provisional)","بعد تخصيص الفكة المبلغ عنها من نفس الكيس (مبدئي)")}: <strong dir="ltr">{signed(s.paired?s.net+pairedAllocation:null)}</strong></p>
          <details className="mt-4 rounded-xl border p-3"><summary className="cursor-pointer font-semibold">{tr("All reported stop declarations","كل إقرارات الفكة في المواقع")} · {banknoteReport.declarations.length}</summary><div className="mt-3 space-y-2">{banknoteReport.declarations.map(d=><div key={d.stopId} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border p-3 text-sm"><div><Link className="font-semibold underline" href={"/routes/"+d.routeId}>{d.machine}</Link><p className="text-xs text-slate-500">{when(d.recordedAt,locale)} · {d.operator} · {tr("Reported by","أبلغ عنه")} {d.recorder}</p><p className="text-xs text-slate-600">{d.value.source==="collected_cash"?tr("Collected cash","الكاش المسحوب"):d.value.source==="other_funds"?tr("Other funds","مصدر آخر"):tr("None added","لم تتم إضافة فكة")}</p></div><strong dir="ltr">{money(d.value.amount*100)}</strong></div>)}</div></details>
        </>}
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5" aria-label={tr("Large differences","الفروقات الكبيرة")}>
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold text-slate-950">{tr("Priority review","أولوية المراجعة")}</h2><p className="mt-1 text-sm text-slate-600">{tr("Largest absolute differences, with the recorded collection operator and counter.","أكبر الفروقات المطلقة مع المحصل المسجل ومن قام بالعد.")}</p></div><strong className="rounded-lg bg-slate-100 px-3 py-2 text-sm">{big.length} {tr("at or above","بقيمة تساوي أو تتجاوز")} {money(range.threshold)}</strong></div>
        <div className="mt-4 grid gap-3 xl:grid-cols-2">{big.map(row=><RowCard key={row.id} row={row} tr={tr} locale={locale} reportHref={reportHref} canCompare={canCompare} banknote={banknoteReport.byCollection.get(row.id)} banknoteUnavailable={banknoteUnavailable} large/>)}</div>
        {!big.length?<p className="mt-4 text-sm text-slate-500">{tr("No matched pickup meets the selected threshold.","لا توجد سحوبات مطابقة تتجاوز الحد المحدد.")}</p>:null}
      </section>
      <div className="grid gap-4 2xl:grid-cols-2"><GroupSummary title={tr("By machine","حسب الماكينة")} description={tr("Net offsets within each machine; compare coverage before conclusions.","تعادل الفروقات داخل كل ماكينة؛ راجع التغطية قبل الاستنتاج.")} groups={groupsMachine} tr={tr}/><GroupSummary title={tr("By recorded collector","حسب المحصل المسجل")} description={tr("Grouped by who removed the cash, not a finding of personal liability. Counting is shown separately in each record.","حسب من سحب النقد، وليس إثبات مسؤولية شخصية. يظهر القائم بالعد منفصلاً في كل سجل.")} groups={groupsOperator} tr={tr}/></div>
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"><h2 className="text-lg font-bold">{tr("Needs a count or XY entry","بحاجة إلى عد أو إدخال XY")} · {unmatched.length}</h2><p className="mt-1 text-sm text-slate-600">{tr("These records are not included in the paired discrepancy.","هذه السجلات غير مشمولة في الفرق بين الفترات المطابقة.")}</p><div className="mt-4 grid gap-3 xl:grid-cols-2">{unmatched.map(row=><RowCard key={row.id} row={row} tr={tr} locale={locale} reportHref={reportHref} canCompare={canCompare} banknote={banknoteReport.byCollection.get(row.id)} banknoteUnavailable={banknoteUnavailable} large={false}/>)}</div>{!unmatched.length?<p className="mt-3 text-sm text-slate-500">{tr("All selected removals have a matching comparison.","كل السحوبات المحددة لديها مقارنة مطابقة.")}</p>:null}</section>
      <details className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"><summary className="cursor-pointer font-bold text-slate-950">{tr("All cash removals and comparison details","كل السحوبات وتفاصيل المقارنة")} · {rows.length}</summary><div className="mt-4 grid gap-3 xl:grid-cols-2">{details.map(row=><RowCard key={row.id} row={row} tr={tr} locale={locale} reportHref={reportHref} canCompare={canCompare} banknote={banknoteReport.byCollection.get(row.id)} banknoteUnavailable={banknoteUnavailable} large={row.difference!==null&&Math.abs(row.difference)>=range.threshold}/>)}</div></details>
      <p className="text-xs leading-5 text-slate-500">{tr("This is a read-only cash-removal closing report, not a sales-accrual or available-bank-balance report. Saved successful cash-only XY totals are not counted twice; older windows may start before the selected range. Nothing is posted or changed in Finance.","هذا تقرير قراءة فقط لإقفال النقد حسب السحب، وليس تقرير المبيعات المستحقة أو الرصيد البنكي. لا تتكرر إجماليات XY النقدية المحفوظة وقد تبدأ بعض الفترات قبل الفترة المحددة. لا يغير التقرير أي قيود مالية.")}</p>
    </>}
  </main>;
}
