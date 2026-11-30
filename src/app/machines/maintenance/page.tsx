import Link from "next/link";
import { PaginationControls } from "@/components/PaginationControls";
import { DataTable, EmptyState, ErrorState, PageHeader, SecondaryButton, StatusBadge, MobileCardList, MobileRecordCard } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient } from "@/lib/auth";
import { getServerI18n } from "@/lib/i18n/server";
import { formatMachineDisplayName, formatSiteLabel } from "@/lib/machine-site-display";
import { cleanSearchParams, getPagination, SearchParamsRecord, supabaseLikePattern } from "@/lib/pagination";

export const dynamic = "force-dynamic";

export default async function MachineMaintenancePage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const {locale}=await getServerI18n(),tr=(en:string,ar:string)=>locale==="ar"?ar:en;
  const params = cleanSearchParams(await searchParams);
  const view=params.view==="machines"?"machines":params.view==="history"?"history":"issues";
  const { page, pageSize, from, to } = getPagination(params);
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) {
    return (
      <>
        <ErrorState title="Maintenance unavailable" body="Supabase is not configured, so Snacky OS cannot load maintenance records." />
      </>
    );
  }

  // Each tab has an independent page. Do not use one offset for two unrelated lists.
  const [{data:machines,count:machineCount,error:machinesError},{data:maintenanceIssues,count:issueCount,error:issuesError}]=await Promise.all([
    view==="machines"?supabase.from("machines").select("*, locations(*)",{count:"exact"}).eq("status","maintenance").order("machine_code").order("id").range(from,to):Promise.resolve({data:[],count:0,error:null}),
    view!=="machines"?(()=>{
      let query=supabase.from("issues").select("id, issue_type, priority, status, description, created_at, machines(name)",{count:"exact"})
        .ilike("issue_type",supabaseLikePattern("maintenance")).is("archived_at",null);
      query=view==="history"?query.in("status",["resolved","closed"]):query.not("status","in","(resolved,closed)");
      return query.order("created_at",{ascending:false}).order("id",{ascending:false}).range(from,to);
    })():Promise.resolve({data:[],count:0,error:null}),
  ]);
  const loadError = machinesError ?? issuesError;
  if (loadError) {
    console.error("[machines] Failed to load maintenance", loadError);
    return (
      <>
        <ErrorState title="Could not load maintenance" body="Snacky OS could not load maintenance machines or issues from Supabase." action={<SecondaryButton href="/machines/maintenance">Retry</SecondaryButton>} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={tr("Maintenance","الصيانة")}
        subtitle={tr("Machines marked for maintenance, open maintenance-labelled cases, and resolved history. For other faults use Customer Issues.","الماكينات المحددة للصيانة والبلاغات المصنفة للصيانة والسجل المغلق. للأعطال الأخرى راجع بلاغات العملاء.")}
        breadcrumbs={[
          { label: "Machines", href: "/machines" },
          { label: "Maintenance" },
        ]}
      />

      <nav className="mb-4 flex flex-wrap gap-2" aria-label={tr("Maintenance views","أقسام الصيانة")}>{[["issues",tr("Open cases","بلاغات مفتوحة")],["machines",tr("Machines in maintenance","ماكينات في الصيانة")],["history",tr("Resolved history","سجل مغلق")]].map(([key,label])=><Link key={key} href={`/machines/maintenance?view=${key}&pageSize=${pageSize}`} aria-current={view===key?"page":undefined} className={view===key?"btn-primary":"btn-secondary"}>{label}</Link>)}</nav>
      {view==="machines"?<section className="mb-6">
        <h2 className="mb-4 text-base font-semibold text-slate-900">Machines in maintenance</h2>
        {!machines?.length ? (
          <EmptyState title="No machines in maintenance" body="Machines marked maintenance will appear here." />
        ) : (
          <>
            <MobileCardList>{machines.map((machine:any)=><MobileRecordCard key={machine.id}><div className="flex flex-wrap justify-between gap-2"><strong>{formatMachineDisplayName(machine,{includeArea:false})}</strong><StatusBadge status={machine.status}/></div><p className="mt-2 text-sm text-slate-600">{formatSiteLabel(machine.locations,{includeArea:true,fallback:"—"})}</p><Link href={`/machines/${machine.id}`} className="btn-secondary mt-3 w-full">{tr("View machine","عرض الماكينة")}</Link></MobileRecordCard>)}</MobileCardList>
            <DataTable className="hidden md:block" headers={["Code", "Machine", "Site", "Status"]}>
              {machines.map((machine: any) => (
                <tr key={machine.id}>
                  <td>{machine.machine_code}</td>
                  <td className="font-medium text-slate-900"><Link href={`/machines/${machine.id}`} className="link-secondary">{formatMachineDisplayName(machine, { includeArea: false })}</Link></td>
                  <td>{formatSiteLabel(machine.locations, { includeArea: true, fallback: "-" })}</td>
                  <td><StatusBadge status={machine.status} /></td>
                </tr>
              ))}
            </DataTable>
            <PaginationControls basePath="/machines/maintenance" searchParams={params} page={page} pageSize={pageSize} totalCount={machineCount ?? 0} itemLabel="machines" />
          </>
        )}
      </section>:<section>
        <p className="mb-3 text-sm text-slate-600">{issueCount??"—"} {tr("matching maintenance-labelled cases","بلاغ صيانة مطابق")}</p>
        {!(maintenanceIssues ?? []).length ? (
          <EmptyState title={tr("No cases in this view","لا توجد بلاغات في هذا العرض")} body={tr("Only maintenance-labelled issues are shown. Other machine faults remain in Customer Issues.","تظهر فقط البلاغات المصنفة للصيانة. الأعطال الأخرى في بلاغات العملاء.")} />
        ) : (
          <>
            <MobileCardList>{(maintenanceIssues??[]).map((issue:any)=><MobileRecordCard key={issue.id}><div className="flex flex-wrap justify-between gap-2"><strong>{issue.machines?.name??"—"}</strong><StatusBadge status={issue.priority}/></div><p className="mt-2 text-sm break-words">{issue.description}</p><div className="mt-2 flex items-center justify-between"><StatusBadge status={issue.status}/><Link href={`/issues/${issue.id}`} className="btn-secondary">{tr("Open case","فتح البلاغ")}</Link></div></MobileRecordCard>)}</MobileCardList>
            <DataTable className="hidden md:block" headers={["Machine", "Type", "Priority", "Status", "Description", "Action"]}>
              {(maintenanceIssues ?? []).map((issue: any) => (
                <tr key={issue.id}>
                  <td className="font-medium text-slate-900">{issue.machines?.name ?? "-"}</td>
                  <td>{issue.issue_type}</td>
                  <td><StatusBadge status={issue.priority} /></td>
                  <td><StatusBadge status={issue.status} /></td>
                  <td>{issue.description}</td><td><Link href={`/issues/${issue.id}`} className="link-secondary">{tr("Open","فتح")}</Link></td>
                </tr>
              ))}
            </DataTable>
            <PaginationControls basePath="/machines/maintenance" searchParams={params} page={page} pageSize={pageSize} totalCount={issueCount ?? 0} itemLabel="issues" />
          </>
        )}
      </section>}
    </>
  );
}
