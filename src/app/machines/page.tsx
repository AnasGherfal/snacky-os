import Link from "next/link";
import { PaginationControls } from "@/components/PaginationControls";
import { DataTable, EmptyState, ErrorState, MobileCardList, MobileRecordCard, MobileField, PageHeader, PrimaryButton, SearchInput, SecondaryButton, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient } from "@/lib/auth";
import {getServerI18n} from "@/lib/i18n/server";
import { formatMachineDisplayName, formatSiteLabel } from "@/lib/machine-site-display";
import { cleanSearchParams, getPagination, SearchParamsRecord, supabaseLikePattern } from "@/lib/pagination";

export default async function MachinesPage({ searchParams }: { searchParams: Promise<SearchParamsRecord & { q?: string }> }) {
  const {locale}=await getServerI18n();const ar=locale==="ar";const tr=(en:string,arabic:string)=>ar?arabic:en;
  const params = cleanSearchParams(await searchParams);
  const { page, pageSize, from, to } = getPagination(params);
  const q = String(params.q ?? "");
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

  const xyState=(m:any)=>{
    if(!m.vms_machine_id)return {label:tr("No XY","غير مرتبطة بـ XY"),status:"not_connected"};
    if(!m.last_vms_status_at&&!m.vms_last_synced_at)return {label:tr("Never synced","لم تتزامن"),status:"needs_review"};
    const online=String(m.vms_online_status??"")==="1";
    return {label:online?tr("XY Online","XY متصلة"):tr("XY Offline","XY غير متصلة"),status:online?"active":"offline"};
  };

  const lastXyContact=(m:any)=>{const raw=m.last_vms_status_at??m.vms_last_synced_at;const date=raw?new Date(raw):null;return date&&!Number.isNaN(date.getTime())?date.toLocaleString(ar?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli"}):tr("No XY contact","لا يوجد اتصال");};
  return <>
    <PageHeader title={tr("Machines","الماكينات")} subtitle={tr("Machine locations and operating status.","مواقع الماكينات وحالتها التشغيلية.")} action={<div className="flex flex-wrap gap-2"><PrimaryButton href="/machines/new">{tr("Add machine","إضافة ماكينة")}</PrimaryButton><SecondaryButton href="/machines/setup">{tr("Setup","الإعداد")}{missingSiteCount?` · ${missingSiteCount}`:""}</SecondaryButton></div>}/>
    {missingSiteCount>0?<p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{tr(`${missingSiteCount} machines on this page need a site assignment.`,`${missingSiteCount} ماكينات في هذه الصفحة تحتاج تحديد الموقع.`)} <Link href="/machines/setup" className="font-semibold underline">{tr("Review","مراجعة")}</Link></p>:null}
    <form className="mb-4 flex min-w-0 flex-wrap gap-2">
      <input type="hidden" name="pageSize" value={pageSize}/>
      <div className="min-w-0 flex-1"><SearchInput defaultValue={q} placeholder={tr("Search machines…","ابحث عن ماكينة…")}/></div>
      <button className="btn-secondary" type="submit">{tr("Search","بحث")}</button>
    </form>
    {!data?.length?<EmptyState title={q?tr("No matching machines","لا توجد ماكينات مطابقة"):tr("No machines yet","لا توجد ماكينات بعد")} body={q?tr("Try another machine name or code.","جرّب اسماً أو رمزاً آخر."):tr("Create your first machine to start refill planning.","أضف ماكينة لبدء تخطيط التعبئة.")}/>:<>
      <MobileCardList>{data.map((m:any)=><MobileRecordCard key={m.id}>
        <div className="flex items-start justify-between gap-2"><Link className="min-w-0 break-words font-semibold text-slate-950" href={`/machines/${m.id}`}>{formatMachineDisplayName(m,{includeArea:false})}</Link><StatusBadge status={xyState(m).status} label={xyState(m).label}/></div>
        <div className="mt-1 text-xs text-slate-500" dir="ltr">{m.machine_code}</div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <MobileField label={tr("Site","الموقع")}>{formatSiteLabel(m.locations,{includeArea:true,fallback:"—"})}</MobileField>
          <MobileField label={tr("Snacky status","حالة الماكينة")}><StatusBadge status={m.status}/></MobileField>
          <div className="col-span-2"><MobileField label={tr("Last XY contact","آخر اتصال بـ XY")}><bdi>{lastXyContact(m)}</bdi></MobileField></div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-3"><Link href={`/machines/${m.id}`} className="btn-secondary">{tr("View machine","عرض الماكينة")}</Link><Link href={`/machines/${m.id}/edit`} className="link-secondary">{tr("Edit","تعديل")}</Link></div>
      </MobileRecordCard>)}</MobileCardList>
      <DataTable className="hidden md:block" headers={[tr("Machine","الماكينة"),tr("Site","الموقع"),tr("Type","النوع"),tr("Snacky status","حالة الماكينة"),tr("XY status","حالة اتصال XY"),tr("Actions","الإجراءات")]}>
        {data.map((m:any)=><tr key={m.id}><td><Link href={`/machines/${m.id}`} className="font-semibold text-slate-950">{formatMachineDisplayName(m,{includeArea:false})}</Link><div className="text-xs text-slate-500">{m.machine_code}</div></td><td>{formatSiteLabel(m.locations,{includeArea:true,fallback:"—"})}</td><td>{m.machine_type}</td><td><StatusBadge status={m.status}/></td><td><StatusBadge status={xyState(m).status} label={xyState(m).label}/><div className="mt-1 text-xs text-slate-500"><bdi>{lastXyContact(m)}</bdi></div></td><td><div className="flex flex-wrap gap-2"><Link href={`/machines/${m.id}`} className="link-secondary">{tr("View","عرض")}</Link><Link href={`/machines/${m.id}/edit`} className="link-secondary">{tr("Edit","تعديل")}</Link></div></td></tr>)}
      </DataTable>
      <PaginationControls basePath="/machines" searchParams={params} page={page} pageSize={pageSize} totalCount={count??0} itemLabel={tr("machines","ماكينات")}/>
    </>}
  </>;
}
