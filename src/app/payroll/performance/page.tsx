import Link from "next/link";
import { redirect } from "next/navigation";
import { ErrorState, PageHeader, StatusBadge } from "@/components/ui";
import { getCurrentProfile } from "@/lib/auth";
import { canManagePayroll } from "@/lib/authz";
import { getServerI18n } from "@/lib/i18n/server";
import { getPayrollV2ServerClient } from "@/lib/payroll-v2";

export const dynamic = "force-dynamic";

type Member = { id: string; full_name: string; active: boolean; role: string; roles: string[] | null };
type Route = { id: string; operator_id: string | null; route_date: string; status: string };
type Stop = { id: string; route_id: string; machine_id: string; status: string; arrived_at: string | null; completed_at: string | null };
type Incident = { id: string; operator_id: string; incident_date: string; machine_id: string | null; route_id: string | null; severity: string; mistake_type: string; status: string; description: string; notes: string | null; deduction_amount_lyd: number | string };
type Followup = { id: string; operator_id: string | null; source_record_id: string | null; incident_date: string; title: string; description: string; next_action: string | null; action_status: string };
type Machine = { id: string; name: string };
type Advance = {id:string;operator_id:string;amount_lyd:number|string;description:string;status:string};
type Page<T> = { data: T[] | null; error: { message?: string } | null };
async function all<T>(load: (from: number, to: number) => PromiseLike<Page<T>>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const result = await load(from, from + 999);
    if (result.error) throw new Error(result.error.message || "Query failed");
    const page = result.data ?? [];
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}
const done = new Set(["completed", "reviewed", "verified", "payroll_pending", "paid"]);
const excluded = new Set(["draft", "cancelled", "canceled", "skipped"]);
const money = (value: number) => new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(value) + " LYD";

export default async function OperatorPerformancePage({searchParams}: {searchParams: Promise<{month?: string; operator?: string}>}) {
  const profile = await getCurrentProfile();
  if (!profile || !canManagePayroll(profile)) redirect("/unauthorized");
  const { locale } = await getServerI18n();
  const ar = locale === "ar";
  const tr = (en: string, arabic: string) => ar ? arabic : en;
  const params = await searchParams;
  const current = new Intl.DateTimeFormat("en-CA", {timeZone:"Africa/Tripoli", year:"numeric", month:"2-digit"}).formatToParts(new Date());
  const fallback = current.find(p=>p.type==="year")?.value + "-" + current.find(p=>p.type==="month")?.value;
  const month = typeof params.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month) ? params.month : fallback;
  const [year, m] = month.split("-").map(Number);
  const start = month + "-01";
  const next = m === 12 ? (year+1)+"-01-01" : year+"-"+String(m+1).padStart(2,"0")+"-01";
  const client = await getPayrollV2ServerClient();
  if (!client) return <ErrorState title={tr("Performance unavailable","الأداء غير متاح")} body={tr("Database is not configured.","قاعدة البيانات غير مهيأة.")}/>;
  try {
    const [members, routes, incidents, followups, machines, advances] = await Promise.all([
      all<Member>((f,t)=>client.from("team_members").select("id,full_name,active,role,roles").order("id").range(f,t)),
      all<Route>((f,t)=>client.from("routes").select("id,operator_id,route_date,status").gte("route_date",start).lt("route_date",next).order("id").range(f,t)),
      all<Incident>((f,t)=>client.from("operator_incidents").select("id,operator_id,incident_date,machine_id,route_id,severity,mistake_type,status,description,notes,deduction_amount_lyd").gte("incident_date",start).lt("incident_date",next).order("id").range(f,t)),
      all<Followup>((f,t)=>client.from("management_incident_register").select("id,operator_id,source_record_id,incident_date,title,description,next_action,action_status").gte("incident_date",start).lt("incident_date",next).eq("source_table","operator_incidents").order("id").range(f,t)),
      all<Machine>((f,t)=>client.from("machines").select("id,name").order("id").range(f,t)),
      all<Advance>((f,t)=>client.from("operator_salary_prepayments").select("id,operator_id,amount_lyd,description,status").eq("service_month",start).eq("status","active").order("id").range(f,t)),
    ]);
    const stops: Stop[] = [];
    for(let i=0;i<routes.length;i+=75) {
      const ids=routes.slice(i,i+75).map(r=>r.id);
      stops.push(...await all<Stop>((f,t)=>client.from("route_stops").select("id,route_id,machine_id,status,arrived_at,completed_at").in("route_id",ids).order("id").range(f,t)));
    }
    const ids = new Set([...routes.map(r=>r.operator_id),...incidents.map(i=>i.operator_id),...followups.map(f=>f.operator_id),...advances.map(a=>a.operator_id)]);
    const operators=members.filter(m=>(m.active&&(m.role==="operator"||m.roles?.includes("operator")))||ids.has(m.id)).sort((a,b)=>a.full_name.localeCompare(b.full_name));
    const selected = operators.some(o=>o.id===params.operator) ? params.operator : "";
    const visible = operators.filter(o=>!selected||o.id===selected);
    const machineNames = new Map(machines.map(m=>[m.id,m.name]));
    const statusText = (s:string) => ({pending:tr("Pending approval","بانتظار الاعتماد"),approved:tr("Approved","معتمد"),applied_to_payroll:tr("Applied to payroll","مطبق على المرتب"),cancelled:tr("Cancelled","ملغى")} as Record<string,string>)[s]??s;
    const sum = (rows:Incident[],status:string)=>rows.filter(i=>i.status===status).reduce((n,i)=>n+Number(i.deduction_amount_lyd||0),0);
    const time=(v:string|null)=>v?new Date(v).toLocaleString(ar?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
    return <div className="space-y-6" dir={ar?"rtl":"ltr"}>
      <PageHeader title={tr("Operator performance & deductions","أداء المشغلين والخصومات")} subtitle={tr("Monthly management review of work, incidents and salary deductions.","مراجعة شهرية للإدارة للعمل والمخالفات والخصومات.")} breadcrumbs={[{label:tr("Payroll","المرتبات"),href:"/payroll"},{label:tr("Operator performance","أداء المشغلين")}]} action={<Link className="btn-secondary" href="/payroll/incidents">{tr("Manage incidents","إدارة المخالفات")}</Link>}/>
      <Link className="btn-primary" href="/payroll/service">{tr("Today’s service outcomes & stock risks","نتائج خدمة اليوم ومخاطر المخزون")}</Link>
      <form className="surface-card flex flex-wrap items-end gap-3 p-4">
        <label className="block"><span className="block text-sm">{tr("Month","الشهر")}</span><input className="field-input" type="month" name="month" defaultValue={month}/></label>
        <label className="block"><span className="block text-sm">{tr("Operator","المشغل")}</span><select className="field-input" name="operator" defaultValue={selected}><option value="">{tr("All operators","كل المشغلين")}</option>{operators.map(o=><option key={o.id} value={o.id}>{o.full_name}</option>)}</select></label>
        <button className="btn-primary" type="submit">{tr("Show report","عرض التقرير")}</button>
      </form>
      <p className="text-sm text-slate-600">{tr("Work uses route business dates; incidents use incident dates. Open visits are not automatically missed or late. Deductions below are incident amounts, not net salary. Coverage credits are management follow-ups, not posted payroll.","العمل حسب تاريخ الجولة والمخالفات حسب تاريخ الواقعة. الزيارات المفتوحة ليست بالضرورة متأخرة أو فائتة. المبالغ تخص المخالفات وليست صافي المرتب. مستحقات التغطية متابعات إدارية وليست مبالغ مصروفة.")}</p>
      {!visible.length?<div className="surface-card p-4">{tr("No operators found.","لا يوجد مشغلون.")}</div>:null}
      <div className="grid gap-4 xl:grid-cols-2">{visible.map(o=>{
        const rr=routes.filter(r=>r.operator_id===o.id);
        const activeRoutes=rr.filter(r=>!excluded.has(r.status));
        const routeIds=new Set(activeRoutes.map(r=>r.id));
        const ss=stops.filter(s=>routeIds.has(s.route_id));
        const completed=ss.filter(s=>done.has(s.status));
        const ii=incidents.filter(i=>i.operator_id===o.id);
        const aa=advances.filter(a=>a.operator_id===o.id);
        const historicalRouteIds=new Set(rr.filter(r=>r.status!=="draft").map(r=>r.id));
        const skipped=stops.filter(s=>historicalRouteIds.has(s.route_id)&&s.status==="skipped");
        const live=ii.filter(i=>i.status!=="cancelled");
        const ff=followups.filter(f=>f.operator_id===o.id||ii.some(i=>i.id===f.source_record_id));
        const metrics=[
          [tr("Completed routes","الجولات المكتملة"),activeRoutes.filter(r=>done.has(r.status)).length+" / "+activeRoutes.length],
          [tr("Completed visits","الزيارات المكتملة"),String(completed.length)],
          [tr("Open visits","الزيارات المفتوحة"),String(ss.filter(s=>!done.has(s.status)&&!excluded.has(s.status)).length)],
          [tr("Recorded skipped visits","زيارات متجاوزة مسجلة"),String(skipped.length)],
          [tr("Salary already paid","مدفوع من المرتب"),money(aa.reduce((n,a)=>n+Number(a.amount_lyd||0),0))],
          [tr("Machines serviced","الماكينات المخدومة"),String(new Set(completed.map(s=>s.machine_id)).size)],
          [tr("Recorded incidents","المخالفات المسجلة"),String(live.length)],
          [tr("Serious / critical","جسيمة / حرجة"),String(live.filter(i=>["level_3_serious","level_4_critical"].includes(i.severity)).length)],
          [tr("Approved, not applied","معتمد غير مطبق"),money(sum(ii,"approved"))],
          [tr("Pending deductions","خصومات قيد الاعتماد"),money(sum(ii,"pending"))],
          [tr("Applied deductions","خصومات مطبقة"),money(sum(ii,"applied_to_payroll"))],
        ];
        return <section key={o.id} className="surface-card space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-semibold">{o.full_name}</h2><Link className="link-secondary" href={"/team/"+o.id}>{tr("Team profile","ملف الموظف")}</Link></div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{metrics.map(([label,value])=><div key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3"><div className="text-xs text-slate-600">{label}</div><div className="mt-1 text-lg font-semibold tabular-nums">{value}</div></div>)}</div>
          {aa.length?<details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer font-medium">{tr("Salary prepayments (not penalties)","مدفوعات المرتب (ليست خصومات جزائية)")}</summary>{aa.map(a=><p key={a.id} className="text-sm mt-2">{money(Number(a.amount_lyd))} · {a.description}</p>)}</details>:null}
          <h3 className="font-semibold">{tr("Incident history","سجل المخالفات")}</h3>
          {!ii.length?<p className="text-sm text-slate-500">{tr("No incidents this month.","لا توجد مخالفات هذا الشهر.")}</p>:ii.slice().sort((a,b)=>b.incident_date.localeCompare(a.incident_date)).map(i=><details key={i.id} className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-sm"><span className="font-medium">{i.incident_date} · {i.machine_id?machineNames.get(i.machine_id)??tr("Unknown machine","ماكينة غير معروفة"):tr("General","عام")} · {money(Number(i.deduction_amount_lyd))}</span><span className="ms-2 text-xs text-slate-600">{statusText(i.status)}</span></summary><div className="mt-2 space-y-2 text-sm"><StatusBadge status={i.severity}/><p dir="auto">{i.description}</p>{i.notes?<p className="whitespace-pre-wrap text-xs text-slate-600" dir="auto">{i.notes}</p>:null}{i.route_id?<Link className="link-secondary" href={"/routes/"+i.route_id}>{tr("View route","عرض الجولة")}</Link>:null}</div></details>)}
          {ff.length?<div className="space-y-2"><h3 className="font-semibold">{tr("Linked management follow-ups","المتابعات الإدارية المرتبطة")}</h3>{ff.map(f=><details key={f.id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><summary className="cursor-pointer font-medium">{f.incident_date} · {f.title}</summary><p className="mt-2" dir="auto">{f.description}</p>{f.next_action?<p className="mt-2" dir="auto">{f.next_action}</p>:null}<StatusBadge status={f.action_status}/></details>)}</div>:null}
          <details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer font-medium">{tr("Visit history & recorded times","سجل الزيارات والأوقات المسجلة")}</summary><div className="mt-2 divide-y divide-slate-100">{ss.slice().sort((a,b)=>(b.arrived_at??"").localeCompare(a.arrived_at??"")).map(s=><div key={s.id} className="py-2 text-sm"><Link className="link-secondary" href={"/routes/"+s.route_id}>{machineNames.get(s.machine_id)??tr("Unknown machine","ماكينة غير معروفة")}</Link><span className="ms-2"><StatusBadge status={s.status}/></span><div className="text-xs text-slate-600">{tr("Arrival","الوصول")}: {time(s.arrived_at)} · {tr("Completion","الإكمال")}: {time(s.completed_at)}</div></div>)}</div></details>
        </section>;
      })}</div>
    </div>;
  } catch (error) {
    console.error("[operator-performance] load failed",error);
    return <ErrorState title={tr("Could not load operator performance","تعذر تحميل أداء المشغلين")} body={tr("The report could not be loaded completely. Retry rather than relying on incomplete totals.","تعذر تحميل التقرير كاملاً. أعد المحاولة بدلاً من الاعتماد على إجماليات ناقصة.")}/>;
  }
}
