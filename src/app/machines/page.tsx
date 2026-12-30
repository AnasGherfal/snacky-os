import Link from "next/link";
import { PaginationControls } from "@/components/PaginationControls";
import { DataTable, EmptyState, ErrorState, MobileCardList, MobileRecordCard, MobileField, PageHeader, PrimaryButton, SecondaryButton, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient } from "@/lib/auth";
import {getServerI18n} from "@/lib/i18n/server";
import { machineConnectionState, machineConnectionLabel } from "@/lib/machine-connection-state";
import { formatMachineDisplayName, formatSiteLabel } from "@/lib/machine-site-display";
import { cleanSearchParams, getPagination, SearchParamsRecord, supabaseLikePattern } from "@/lib/pagination";

export default async function MachinesPage({ searchParams }: { searchParams: Promise<SearchParamsRecord & { q?: string }> }) {
  const {locale}=await getServerI18n();const ar=locale==="ar";const tr=(en:string,arabic:string)=>ar?arabic:en;
  const params = cleanSearchParams(await searchParams);
  const { page, pageSize, from, to } = getPagination(params);
  const q = typeof params.q==="string"?params.q.trim().slice(0,160):"";
  const statuses=["planned","incoming","standby","active","inactive","maintenance","relocated","retired"];
  const status=typeof params.status==="string"&&(statuses.includes(params.status)||params.status==="all")?params.status:"active";
  const site=typeof params.site==="string"&&["linked","unlinked"].includes(params.site)?params.site:"";
  const s = await getAuthenticatedSupabaseServerClient();
  if (!s) {
    return (
      <>
        <ErrorState title="Machines unavailable" body="Supabase is not configured, so Snacky OS cannot load machines." />
      </>
    );
  }
  let query = s.from("machines").select("*, locations(*)", { count: "exact" }).order("machine_code");
  if (q.trim()) {
    const pattern = supabaseLikePattern(q.replaceAll(",", " "));
    query = query.or(["name", "machine_code", "vms_machine_id", "machine_type"].map((column) => `${column}.ilike.${pattern}`).join(","));
  }
  if(status!=="all")query=query.eq("status",status);
  if(site==="unlinked")query=query.is("location_id",null);
  if(site==="linked")query=query.not("location_id","is",null);
  const { data, count, error } = await query.range(from, to);
  if (error) {
    console.error("[machines] Failed to load machines", error);
    return (
      <>
        <ErrorState title="Could not load machines" body="Snacky OS could not load real machine records from Supabase." action={<SecondaryButton href="/machines">Retry</SecondaryButton>} />
      </>
    );
  }

  const missingSiteCount=(data??[]).filter((m:any)=>!m.location_id).length;

  const now=new Date();
  const xyState=(m:any)=>machineConnectionLabel(machineConnectionState(m,now).state,ar);
  const lastXyContact=(m:any)=>{const at=machineConnectionState(m,now).reportedAt;return at?new Date(at).toLocaleString(ar?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli"}):tr("No XY status report","لا يوجد تقرير حالة XY");};
  const labels:Record<string,string>={planned:tr("Planned","مخطط"),incoming:tr("Incoming","قادمة"),standby:tr("Standby","احتياط"),active:tr("Active","نشطة"),inactive:tr("Inactive","غير نشطة"),maintenance:tr("Maintenance","صيانة"),relocated:tr("Relocated","تم نقلها"),retired:tr("Retired","متوقفة نهائياً")};
  return <>
    <PageHeader title={tr("Machines","الماكينات")} subtitle={tr("Machine locations and operating status.","مواقع الماكينات وحالتها التشغيلية.")} action={<div className="flex flex-wrap gap-2"><PrimaryButton href="/machines/new">{tr("Add machine","إضافة ماكينة")}</PrimaryButton><SecondaryButton href="/machines/setup">{tr("Setup","الإعداد")}{missingSiteCount?` · ${missingSiteCount}`:""}</SecondaryButton></div>}/>
    {missingSiteCount>0?<p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{tr(`${missingSiteCount} machines on this page need a site assignment.`,`${missingSiteCount} ماكينات في هذه الصفحة تحتاج تحديد الموقع.`)} <Link href="/machines/setup" className="font-semibold underline">{tr("Review","مراجعة")}</Link></p>:null}
    <p className="mb-3 text-xs text-slate-600">{tr("XY status is the last reported connection, not a live machine test. Reports older than 30 minutes are marked outdated.","حالة اتصال XY هي آخر تقرير وليست اختباراً مباشراً للماكينة. التقارير الأقدم من 30 دقيقة تظهر كقديمة.")}</p>
    <form className="surface-card mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto] lg:items-end">
      <input type="hidden" name="pageSize" value={pageSize}/>
      <label className="min-w-0"><span className="mb-1 block text-xs font-semibold">{tr("Machine or XY code","الماكينة أو رمز XY")}</span><input name="q" type="search" defaultValue={q} className="field-input" placeholder={tr("Search machines…","ابحث عن ماكينة…")}/></label>
      <label className="min-w-0"><span className="mb-1 block text-xs font-semibold">{tr("Operating status","الحالة التشغيلية")}</span><select name="status" defaultValue={status} className="field-input"><option value="all">{tr("All statuses · management","كل الحالات · الإدارة")}</option>{statuses.map(value=><option key={value} value={value}>{labels[value]}</option>)}</select></label>
      <label className="min-w-0"><span className="mb-1 block text-xs font-semibold">{tr("Site assignment","ربط الموقع")}</span><select name="site" defaultValue={site} className="field-input"><option value="">{tr("All sites","كل المواقع")}</option><option value="linked">{tr("Assigned","مرتبطة")}</option><option value="unlinked">{tr("No site","بلا موقع")}</option></select></label>
      <div className="flex gap-2"><button className="btn-primary flex-1" type="submit">{tr("Filter","تصفية")}</button>{q||status||site?<Link href="/machines" className="btn-secondary">{tr("Reset","مسح")}</Link>:null}</div>
    </form>
    <p className="mb-3 text-sm text-slate-600"><bdi>{count??"—"}</bdi> {tr("matching machines","ماكينات مطابقة")}</p>
    {!data?.length?<EmptyState title={q||status||site?tr("No matching machines","لا توجد ماكينات مطابقة"):tr("No machines yet","لا توجد ماكينات بعد")} body={q||status||site?tr("Try another filter or machine code.","جرّب تصفية أو رمزاً آخر."):tr("Create your first machine to start refill planning.","أضف ماكينة لبدء تخطيط التعبئة.")}/>:<>
      <MobileCardList>{data.map((m:any)=><MobileRecordCard key={m.id}>
        <div className="flex items-start justify-between gap-2"><Link className="min-w-0 break-words font-semibold text-slate-950" href={`/machines/${m.id}`}>{formatMachineDisplayName(m,{includeArea:false})}</Link><StatusBadge status={xyState(m).status} label={xyState(m).label}/></div>
        <div className="mt-1 text-xs text-slate-500" dir="ltr">{m.machine_code}</div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <MobileField label={tr("Site","الموقع")}>{formatSiteLabel(m.locations,{includeArea:true,fallback:"—"})}</MobileField>
          <MobileField label={tr("Snacky status","حالة الماكينة")}><StatusBadge status={m.status} label={labels[m.status]??m.status}/></MobileField>
          <div className="col-span-2"><MobileField label={tr("Last XY contact","آخر اتصال بـ XY")}><bdi>{lastXyContact(m)}</bdi></MobileField></div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-3"><Link href={`/machines/${m.id}`} className="btn-secondary">{tr("View machine","عرض الماكينة")}</Link><Link href={`/machines/${m.id}/edit`} className="link-secondary">{tr("Edit","تعديل")}</Link></div>
      </MobileRecordCard>)}</MobileCardList>
      <DataTable className="hidden md:block" headers={[tr("Machine","الماكينة"),tr("Site","الموقع"),tr("Type","النوع"),tr("Snacky status","حالة الماكينة"),tr("XY status","حالة اتصال XY"),tr("Actions","الإجراءات")]}>
        {data.map((m:any)=><tr key={m.id}><td><Link href={`/machines/${m.id}`} className="font-semibold text-slate-950">{formatMachineDisplayName(m,{includeArea:false})}</Link><div className="text-xs text-slate-500">{m.machine_code}</div></td><td>{formatSiteLabel(m.locations,{includeArea:true,fallback:"—"})}</td><td>{m.machine_type}</td><td><StatusBadge status={m.status} label={labels[m.status]??m.status}/></td><td><StatusBadge status={xyState(m).status} label={xyState(m).label}/><div className="mt-1 text-xs text-slate-500"><bdi>{lastXyContact(m)}</bdi></div></td><td><div className="flex flex-wrap gap-2"><Link href={`/machines/${m.id}`} className="link-secondary">{tr("View","عرض")}</Link><Link href={`/machines/${m.id}/edit`} className="link-secondary">{tr("Edit","تعديل")}</Link></div></td></tr>)}
      </DataTable>
      <PaginationControls basePath="/machines" searchParams={params} page={page} pageSize={pageSize} totalCount={count??0} itemLabel={tr("machines","ماكينات")}/>
    </>}
  </>;
}
