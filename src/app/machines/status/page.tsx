import Link from "next/link";
import { PaginationControls } from "@/components/PaginationControls";
import { DataTable, EmptyState, ErrorState, PageHeader, SecondaryButton, StatusBadge, MobileCardList, MobileRecordCard, MobileField } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient } from "@/lib/auth";
import { getServerI18n } from "@/lib/i18n/server";
import { machineConnectionState, machineConnectionLabel } from "@/lib/machine-connection-state";
import { formatMachineDisplayName, formatSiteLabel } from "@/lib/machine-site-display";
import { cleanSearchParams, getPagination, SearchParamsRecord } from "@/lib/pagination";

export const dynamic = "force-dynamic";

const machineStatuses = ["planned", "incoming", "standby", "active", "inactive", "maintenance", "relocated", "retired"];

export default async function MachineStatusPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const {locale}=await getServerI18n(),ar=locale==="ar",tr=(en:string,arabic:string)=>ar?arabic:en;
  const params = cleanSearchParams(await searchParams);
  const statusFilter=typeof params.status==="string"&&machineStatuses.includes(params.status)?params.status:"";
  const labels:Record<string,string>={planned:tr("Planned","مخطط"),incoming:tr("Incoming","قادمة"),standby:tr("Standby","احتياط"),active:tr("Active","نشطة"),inactive:tr("Inactive","غير نشطة"),maintenance:tr("Maintenance","صيانة"),relocated:tr("Relocated","تم نقلها"),retired:tr("Retired","متوقفة نهائياً")};
  const { page, pageSize, from, to } = getPagination(params);
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) {
    return (
      <>
        <ErrorState title="Machine status unavailable" body="Supabase is not configured, so Snacky OS cannot load machine status." />
      </>
    );
  }

  let machineQuery=supabase.from("machines").select("*, locations(*)",{count:"exact"}).order("status").order("machine_code").order("id");
  if(statusFilter)machineQuery=machineQuery.eq("status",statusFilter);
  const [{ data, count, error }, statusCountsResults] = await Promise.all([
    machineQuery.range(from,to),
    Promise.all(machineStatuses.map((status) => supabase.from("machines").select("id", { count: "exact", head: true }).eq("status", status))),
  ]);

  if (error) {
    console.error("[machines] Failed to load machine status", error);
    return (
      <>
        <ErrorState title="Could not load machine status" body="Snacky OS could not load machine status records from Supabase." action={<SecondaryButton href="/machines/status">Retry</SecondaryButton>} />
      </>
    );
  }

  const rows = data ?? [];
  const statusCounts = Object.fromEntries(machineStatuses.map((status, index) => [status, statusCountsResults[index]?.error ? null : statusCountsResults[index]?.count ?? null]));

  return (
    <>
      <PageHeader
        title={tr("Machine status","حالة الماكينات")}
        subtitle={tr("Operating status is distinct from the last timestamped XY connection report.","الحالة التشغيلية تختلف عن آخر تقرير لاتصال XY.")}
        breadcrumbs={[
          { label: "Machines", href: "/machines" },
          { label: "Status" },
        ]}
      />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-slate-600">{tr("Filter by operating status","تصفية حسب الحالة التشغيلية")}</p><Link href="/machines/status" className="btn-secondary" aria-current={!statusFilter?"page":undefined}>{tr("All machines","كل الماكينات")}</Link></div>
      <section className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Object.entries(statusCounts).map(([status,count])=><Link key={status} href={`/machines/status?status=${status}&pageSize=${pageSize}`} aria-current={statusFilter===status?"page":undefined} className={`surface-card ${statusFilter===status?"ring-2 ring-emerald-700":""}`}><div className="text-sm text-slate-500">{labels[status]??status}</div><div className="mt-1 text-2xl font-semibold text-slate-950">{count??"—"}</div></Link>)}
      </section>
      {!rows.length ? (
        <EmptyState title={tr("No matching machines","لا توجد ماكينات مطابقة")} body={tr("Choose another status or show all machines.","اختر حالة أخرى أو اعرض جميع الماكينات.")} />
      ) : (
        <>
          <MobileCardList>{rows.map((machine:any)=>{const badge=machineConnectionLabel(machineConnectionState(machine).state,ar);return <MobileRecordCard key={machine.id}><div className="flex flex-wrap justify-between gap-2"><Link href={`/machines/${machine.id}`} className="font-semibold">{formatMachineDisplayName(machine,{includeArea:false})}</Link><StatusBadge status={machine.status} label={labels[machine.status]??machine.status}/></div><div className="mt-3 grid grid-cols-2 gap-2"><MobileField label={tr("Code","الرمز")}><bdi>{machine.machine_code}</bdi></MobileField><MobileField label={tr("XY report","تقرير XY")}><StatusBadge status={badge.status} label={badge.label}/></MobileField></div><Link href={`/machines/${machine.id}`} className="btn-secondary mt-3 w-full">{tr("Open machine","فتح الماكينة")}</Link></MobileRecordCard>})}</MobileCardList>
          <DataTable className="hidden md:block" headers={[tr("Code","الرمز"),tr("Machine","الماكينة"),tr("Type","النوع"),tr("Site","الموقع"),tr("Status","الحالة"),tr("Actions","الإجراءات")]}>
            {rows.map((machine: any) => (
              <tr key={machine.id}>
                <td>{machine.machine_code}</td>
                <td className="font-medium text-slate-900">{formatMachineDisplayName(machine, { includeArea: false })}</td>
                <td>{machine.machine_type}</td>
                <td>{formatSiteLabel(machine.locations, { includeArea: true, fallback: "-" })}</td>
                <td><StatusBadge status={machine.status} /></td>
                <td><Link href={`/machines/${machine.id}`} className="btn-secondary">{tr("Open","فتح")}</Link></td>
              </tr>
            ))}
          </DataTable>
          <PaginationControls basePath="/machines/status" searchParams={params} page={page} pageSize={pageSize} totalCount={count ?? 0} itemLabel="machines" />
        </>
      )}
    </>
  );
}
