import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader, ErrorState } from "@/components/ui";
import { getCurrentProfile } from "@/lib/auth";
import { canManagePayroll } from "@/lib/authz";
import { getServerI18n } from "@/lib/i18n/server";
import { getPayrollV2ServerClient } from "@/lib/payroll-v2";
import { serviceTargets, tripoliClock, scheduleStatus, stockReview } from "@/lib/service-outcomes";

export const dynamic="force-dynamic";
type Machine={id:string;name:string;status:string};
type Coverage={machine_id:string;value:{enabled?:boolean;primaryId?:string;backupId?:string}|null};
type Member={id:string;full_name:string;active:boolean;active_status:string};
type Visit={machine_id:string;route_id:string;status:string;completed_at:string|null};
type ActiveStop={machine_id:string;route_id:string;status:string;routes:{operator_id:string|null}|Array<{operator_id:string|null}>};
type Observation={machine_id:string;priority:string;oldest_at:string|null;unknown_lanes:number;unmapped_lanes:number;empty_lanes:number;low_lanes:number;average_fullness:number|null};
export default async function ServiceOutcomesPage(){
  const profile=await getCurrentProfile();
  if(!profile||profile.active_status!=="active"||profile.must_change_password||!canManagePayroll(profile))redirect("/unauthorized");
  const {locale}=await getServerI18n();
  const ar=locale==="ar",tr=(en:string,a:string)=>ar?a:en;
  const client=await getPayrollV2ServerClient();
  if(!client)return <ErrorState title={tr("Service review unavailable","متابعة الخدمة غير متاحة")} body={tr("Database unavailable.","قاعدة البيانات غير متاحة.")}/>;
  try {
    const now=new Date(),clock=tripoliClock(now);
    // Tripoli is UTC+02:00 year round. Filter on actual completion, not the route's creation/business date.
    const midnight=new Date(clock.day+"T00:00:00+02:00");
    const next=new Date(midnight.getTime()+86400000);
    const [machines,coverage,members,visits,obs,activeStops]=await Promise.all([
      client.from("machines").select("id,name,status").eq("status","active"),
      client.from("smart_work_coverage_settings").select("machine_id,value").eq("kind","machine"),
      client.from("team_members").select("id,full_name,active,active_status"),
      client.from("route_stops").select("machine_id,route_id,status,completed_at").gte("completed_at",midnight.toISOString()).lt("completed_at",next.toISOString()),
      client.rpc("snacky_smart_duty_observations"),
      client.from("route_stops").select("machine_id,route_id,status,routes!inner(operator_id,route_date,status)").in("routes.status",["assigned","in_progress","pickup_confirmed"]).lte("routes.route_date",clock.day).not("status","in","(completed,skipped,canceled)"),
    ]);
    for(const result of [machines,coverage,members,visits,obs,activeStops])if(result.error)throw new Error(result.error.message);
    const ms=(machines.data??[]) as Machine[],cs=(coverage.data??[]) as Coverage[],mm=(members.data??[]) as Member[],vs=(visits.data??[]) as Visit[],os=(obs.data??[]) as Observation[];
    const open=(activeStops.data??[]) as unknown as ActiveStop[];
    const names=new Map(mm.filter(m=>m.active&&m.active_status==="active").map(m=>[m.id,m.full_name]));
    const statusLabels:Record<string,string>={not_scheduled:tr("No planned visit today","لا زيارة مخططة اليوم"),upcoming:tr("Upcoming","موعد قادم"),due_soon:tr("Due within one hour","الموعد خلال ساعة"),deadline_passed:tr("Deadline passed · review","تجاوز الموعد · للمراجعة"),recorded_on_time:tr("Visit recorded on time","زيارة مسجلة في الموعد"),recorded_late:tr("Visit recorded late","زيارة مسجلة متأخرة")};
    const stockLabels:Record<string,string>={verify:tr("Verify readings","تحقق من القراءات"),immediate:tr("Immediate action","تدخل فوري"),urgent:tr("Urgent","عاجل"),today:tr("Service needed","تحتاج خدمة"),healthy:tr("Healthy stock reading","قراءة مخزون جيدة"),monitor:tr("Monitor","متابعة")};
    const rows=ms.map(m=>{
      const target=serviceTargets.find(t=>t.machineId===m.id);
      const machineVisits=vs.filter(v=>v.machine_id===m.id);
      const schedule=target?scheduleStatus(target,now,machineVisits):null;
      const observation=os.find(o=>o.machine_id===m.id);
      const stock=stockReview(observation,now);
      const cfg=cs.find(c=>c.machine_id===m.id)?.value;
      const primary=cfg?.enabled&&cfg.primaryId?names.get(cfg.primaryId):undefined;
      const backup=cfg?.enabled&&cfg.backupId?names.get(cfg.backupId):undefined;
      const assigned=open.filter(s=>s.machine_id===m.id);
      const activeOwners=[...new Set(assigned.map(s=>Array.isArray(s.routes)?s.routes[0]?.operator_id:s.routes?.operator_id))];
      const assignedName=activeOwners.length===1&&activeOwners[0]?names.get(activeOwners[0]):undefined;
      const conflict=activeOwners.length>1||(assigned.length>0&&!assignedName);
      return {m,target,schedule,observation,stock,primary,backup,machineVisits,assigned,assignedName,conflict};
    });
    const rank=(r:typeof rows[number])=>r.stock==="immediate"?0:r.stock==="urgent"?1:r.schedule==="deadline_passed"?2:r.stock==="today"?3:r.schedule==="due_soon"?4:r.stock==="verify"?5:6;
    rows.sort((a,b)=>rank(a)-rank(b)||a.m.name.localeCompare(b.m.name));
    const alerts=rows.filter(r=>["immediate","urgent","today"].includes(r.stock)||["deadline_passed","due_soon"].includes(r.schedule??"")||r.conflict);
    const coverageGaps=alerts.filter(r=>!r.backup);
    const dayNames=ar?["","الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت","الأحد"]:["","Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
    return <div className="space-y-5" dir={ar?"rtl":"ltr"}>
      <PageHeader title={tr("Service outcomes","متابعة نتائج الخدمة")} subtitle={tr("Flexible hours, dependable machines.","مرونة في الوقت والتزام بجاهزية الماكينات.")} breadcrumbs={[{label:tr("Payroll","المرتبات"),href:"/payroll"},{label:tr("Performance","الأداء"),href:"/payroll/performance"}]} action={<Link className="btn-secondary" href="/payroll/service">{tr("Refresh","تحديث")}</Link>}/>
      <div className="surface-card p-4 text-sm space-y-2"><p className="font-semibold">{tr("Pilot · review only · "+clock.day+" "+clock.time+" Tripoli","تجريبي · للمراجعة فقط · "+clock.day+" "+clock.time+" طرابلس")}</p><p>{tr("Visit deadlines are initial service targets, not employee shifts. Stock risk can require service even on an unscheduled day. A recorded visit does not certify inventory accuracy, fault resolution or healthy stock. Management reviews emergencies, access restrictions and coverage before any incident or payroll decision.","المواعيد أهداف أولية لخدمة المواقع وليست ساعات دوام. قد يلزم التدخل بسبب المخزون حتى خارج الأيام المخططة. تسجيل الزيارة لا يثبت دقة المخزون أو إصلاح الأعطال أو الجاهزية. تراجع الإدارة الظروف الطارئة وإمكانية الوصول والتغطية قبل أي مخالفة أو قرار مالي.")}</p><p>{tr("Live coverage settings are shown as configured, not the proposed Yamen/Noury reassignment. No routes, assignments or salaries are changed by this screen. The existing background scan can send in-app reminders; this page itself does not send notifications.","تظهر إعدادات التغطية الحالية وليست إعادة توزيع يامن ونور الدين المقترحة. هذه الشاشة لا تعدل الجولات أو التعيينات أو المرتبات. قد يرسل الفحص الدوري إشعارات داخل النظام؛ لا ترسل هذه الصفحة الإشعارات مباشرة.")}</p></div>
      <div className="grid grid-cols-2 gap-3"><div className="surface-card p-4"><div className="text-sm">{tr("Needs review now","تحتاج مراجعة الآن")}</div><strong className="text-2xl">{alerts.length}</strong></div><div className="surface-card p-4"><div className="text-sm">{tr("Active machines","الماكينات النشطة")}</div><strong className="text-2xl">{rows.length}</strong></div></div>
      {coverageGaps.length>0?<div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm"><strong>{tr("Coverage needed","تغطية مطلوبة")}: {coverageGaps.length}</strong><p>{tr("No active backup is configured for these machines requiring attention. Arrange temporary coverage without changing employment terms.","لا يوجد بديل نشط للماكينات التالية التي تحتاج متابعة. رتب تغطية مؤقتة دون تغيير شروط العمل.")}</p><p>{coverageGaps.map(r=>r.m.name).join(" · ")}</p></div>:null}
      <div className="grid gap-3 lg:grid-cols-2">{rows.map(r=><section key={r.m.id} className="surface-card space-y-2 p-4">
        <h2 className="font-semibold text-lg">{r.m.name}</h2>
        <div className="flex flex-wrap gap-2 text-sm"><span className={"rounded-lg px-3 py-1 "+(["immediate","urgent","today"].includes(r.stock)?"bg-red-100 text-red-900":r.stock==="verify"?"bg-amber-100 text-amber-900":"bg-slate-100 text-slate-800")}>{stockLabels[r.stock]}</span>{r.schedule?<span className={"rounded-lg px-3 py-1 "+(r.schedule==="deadline_passed"||r.schedule==="recorded_late"?"bg-amber-100 text-amber-900":"bg-slate-100 text-slate-800")}>{statusLabels[r.schedule]}</span>:null}</div>
        <p className="text-sm">{tr("Planned service","الخدمة المخططة")}: {r.target?r.target.days.map(d=>dayNames[d]).join(" · ")+" / "+r.target.deadline:tr("Demand-based; no fixed pilot target","حسب الحاجة؛ دون موعد ثابت في التجربة")}</p>
        <p className="text-sm">{tr("Configured primary","المسؤول حسب الإعدادات")}: {r.primary??tr("Needs assignment","يحتاج تعيين")} · {tr("Backup","البديل")}: {r.backup??tr("Needs active backup","يحتاج بديل نشط")}</p>
        {r.conflict?<p className="text-sm font-semibold text-red-800">{tr("Active route ownership requires review","تحتاج مسؤولية الجولة الحالية إلى مراجعة")}</p>:r.assignedName?<p className="text-sm font-medium">{tr("Actual active route operator","مشغل الجولة الحالية")}: {r.assignedName}</p>:null}
        {r.assigned.map(s=><Link key={s.route_id+"-"+s.machine_id} className="link-secondary block text-sm" href={"/routes/"+s.route_id}>{tr("Open assigned route","جولة مسندة مفتوحة")}</Link>)}
        {r.machineVisits.some(v=>v.status==="skipped")?<p className="text-sm text-amber-900">{tr("A visit was skipped today; this does not satisfy the service target.","تم تجاوز زيارة اليوم؛ ولا تعتبر تنفيذاً لموعد الخدمة.")}</p>:null}
        {r.observation&&r.stock!=="verify"?<p className="text-sm">{tr("Empty slots","خانات فارغة")}: {r.observation.empty_lanes} · {tr("Low slots","خانات منخفضة")}: {r.observation.low_lanes}</p>:null}
        {r.observation?.oldest_at?<p className="text-xs text-slate-600">{tr("Oldest reading","أقدم قراءة")}: {new Date(r.observation.oldest_at).toLocaleString(ar?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli"})}</p>:null}
        {r.machineVisits.filter(v=>v.status==="completed").map(v=><Link key={v.route_id} className="link-secondary block text-sm" href={"/routes/"+v.route_id}>{tr("Recorded completed visit","زيارة مكتملة مسجلة")} · {v.completed_at?tripoliClock(new Date(v.completed_at)).time:"—"}</Link>)}
      </section>)}</div>
      <Link className="btn-secondary" href="/payroll/performance">{tr("Monthly performance and deductions","الأداء الشهري والخصومات")}</Link>
    </div>;
  }catch(error){console.error("[service-outcomes] failed",error);return <ErrorState title={tr("Unable to load service review","تعذر تحميل متابعة الخدمة")} body={tr("Data could not be loaded completely. Do not assume machines are healthy.","تعذر تحميل البيانات كاملة. لا تفترض جاهزية الماكينات.")}/>;}
}
