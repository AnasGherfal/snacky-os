import Link from "next/link";
import { redirect } from "next/navigation";
import { PaginationControls } from "@/components/PaginationControls";
import { DataTable, EmptyState, ErrorState, MobileCardList, MobileField, MobileRecordCard, PageHeader, PrimaryButton, SecondaryButton, SectionCard, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canAccessPath, canCountCash, canRecordCashRemoval, canViewFinancials } from "@/lib/authz";
import { cashCustodyStatusLabel, combinedCashPosition, getCashCustodyAlerts, verifiedCashExpectation, verifiedMissingCashAmount } from "@/lib/cash-custody";
import { cashHistoryHref, cashMonthRange, currentLibyaCashMonth, shiftCashMonth } from "@/lib/cash-current-period";
import { cashDateBounds } from "@/lib/finance-workspace-period";
import { getServerI18n } from "@/lib/i18n/server";
import { savedOwnerVmsForCollection } from "@/lib/cash-vms-window";
import { lyd } from "@/lib/format";
import { formatMachineDisplayName } from "@/lib/machine-site-display";
import { cleanSearchParams, getPagination, type SearchParamsRecord } from "@/lib/pagination";

const custodyStatusFilters = [
  { value: "waiting", label: "Uncounted (receipt or count)" },
  { value: "counted", label: "Counted — VMS check pending" },
  { value: "reconciled", label: "Counted & reconciled" },
  { value: "voided", label: "Voided" },
];

function applyCustodyStatusFilter(query: any, status: string | undefined) {
  if (status === "waiting") return query.in("custody_status", ["removed", "in_storage"]);
  if (status === "counted") return query.eq("custody_status", "counted");
  if (status === "reconciled") return query.in("custody_status", ["reconciled", "banked"]);
  if (status === "voided") return query.eq("custody_status", "voided");
  return query;
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(new Date(value));
}

function money(value: number | string | null | undefined) {
  return value === null || value === undefined ? "—" : lyd(Number(value));
}

/** Owner-reported drafts must never be shown as confirmed cash or Finance. */
function ownerReportedDraft(row: any): number | null {
  if (row.actual_cash_collected !== null && row.actual_cash_collected !== undefined) return null;
  const lines = row.machine_links;
  if (!Array.isArray(lines) || lines.length !== 1) return null;
  const v = lines[0]?.expectation_metadata?.owner_reported_cash_count_pending_confirmation?.amount_lyd;
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const amount = Number(v);
  return Number.isFinite(amount) && amount >= 0 && amount < 10000000 ? amount : null;
}

function singleParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function machineSummary(row: any) {
  const links = (row.machine_links ?? []) as Array<{ machine?: any }>;
  if (links.length === 1) return formatMachineDisplayName(links[0].machine ?? null, { includeArea: true });
  if (links.length > 1) return `${links.length} machines — one sealed batch`;
  return "Cash batch";
}

export default async function CashCollectionsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord & { error?: string; success?: string; status?: string; machine_id?: string; operator_id?: string; date_from?: string; date_to?: string; scope?: string }> }) {
  const params = cleanSearchParams(await searchParams);
  // Keep historical dashboard links compatible with the current custody stages.
  const rawStatus = singleParam(params.status);
  const statusParam = rawStatus === "collected_pending_count" ? "waiting" : rawStatus;
  const machineParam = singleParam(params.machine_id);
  const operatorParam = singleParam(params.operator_id);
  const monthParam = singleParam(params.month);
  const explicitFrom = singleParam(params.date_from);
  const explicitTo = singleParam(params.date_to);
  const requestedMonth = !explicitFrom && !explicitTo && monthParam ? cashMonthRange(monthParam) : null;
  const dateFromParam = explicitFrom ?? requestedMonth?.start;
  const dateToParam = explicitTo ?? requestedMonth?.end;
  const scopeParam = singleParam(params.scope);
  const period = currentLibyaCashMonth();
  const currentMonth = period.startDate.slice(0, 7);
  const currentRange = cashMonthRange(currentMonth)!;
  const anchorMonth = dateFromParam && cashMonthRange(dateFromParam.slice(0, 7)) ? dateFromParam.slice(0, 7) : currentMonth;
  // Default to this month's actual removals. Explicit dates and the history link
  // retain access to the immutable older records without calling them current work.
  const defaultCurrentMonth = !dateFromParam && !dateToParam && scopeParam !== "all";
  const dateBounds = cashDateBounds(dateFromParam ?? (defaultCurrentMonth ? period.startDate : undefined), dateToParam ?? (defaultCurrentMonth ? currentRange.end : undefined));
  const effectiveDateFrom = dateBounds.from;
  const effectiveDateTo = dateBounds.toExclusive;
  const errorMessage = singleParam(params.error);
  const successMessage = singleParam(params.success);
  const { page, pageSize, from, to } = getPagination(params);
  const profile = await getCurrentProfile();
  const context = profile ? { id: profile.id, role: profile.role, roles: profile.roles, canAddProducts: profile.can_add_products, teamMemberId: profile.team_member_id, activeStatus: profile.active_status } : null;
  if (!profile || !canAccessPath(context, "/cash-collections")) redirect("/unauthorized");
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) return <ErrorState title="Cash custody unavailable" body="Supabase is not configured." />;
  const canSeeMoney = canViewFinancials(context);
  const {locale}=await getServerI18n();
  const tr=(en:string,ar:string)=>locale==="ar"?ar:en;
  if(!dateBounds.valid)return <ErrorState title={tr("Invalid cash date range","نطاق تاريخ النقد غير صحيح")} body={tr("Enter valid dates with the start on or before the end.","اختر تواريخ صحيحة بحيث لا تكون البداية بعد النهاية.")} action={<SecondaryButton href="/cash-collections">{tr("Reset dates","إعادة ضبط التواريخ")}</SecondaryButton>}/>;
  const historyFilters = { status: statusParam, machine_id: canSeeMoney ? machineParam : undefined, operator_id: canSeeMoney ? operatorParam : undefined, pageSize: String(pageSize) };
  const listContext = {
    ...historyFilters, scope: scopeParam,
    date_from: dateFromParam ?? (defaultCurrentMonth ? currentRange.start : undefined),
    date_to: dateToParam ?? (defaultCurrentMonth ? currentRange.end : undefined),
    page: String(page),
  };
  const recordHref = (id: string) => `/cash-collections/${id}?${new URLSearchParams({ return_to: cashHistoryHref(listContext) })}`;
  const monthHref = (month: string) => cashHistoryHref({ ...historyFilters, month });
  const fullRange = cashMonthRange(anchorMonth);
  const isWholeMonth = defaultCurrentMonth || Boolean(fullRange && dateFromParam === fullRange.start && dateToParam === fullRange.end);
  const isCurrentView = isWholeMonth && anchorMonth === currentMonth;
  const selectedLabel = isWholeMonth
    ? new Intl.DateTimeFormat(locale === "ar" ? "ar-LY" : "en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(anchorMonth + "-01T12:00:00Z"))
    : dateFromParam || dateToParam ? `${dateFromParam ?? tr("Any start", "أي بداية")} – ${dateToParam ?? tr("Any end", "أي نهاية")}` : tr("All dates", "كل التواريخ");
  const monthNavigation = (
    <section aria-label={tr("Cash collection history by month", "سجل التحصيل النقدي حسب الشهر")} className="surface-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-lg font-semibold">{tr("Collection history & photos", "سجل التحصيل والصور")}</h2><p className="text-sm text-slate-600">{tr("Showing removals:", "سحوبات الفترة:")} <strong>{selectedLabel}</strong></p></div>
        <div className="flex flex-wrap gap-2">
          <Link className="btn-secondary" href={monthHref(shiftCashMonth(anchorMonth, -1))}>{tr("Previous month", "الشهر السابق")}</Link>
          {anchorMonth < currentMonth ? <Link className="btn-secondary" href={monthHref(shiftCashMonth(anchorMonth, 1))}>{tr("Next month", "الشهر التالي")}</Link> : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link className={isCurrentView ? "btn-primary" : "btn-secondary"} href={monthHref(currentMonth)}>{tr("This month", "هذا الشهر")}</Link>
        <Link className={isWholeMonth && anchorMonth === shiftCashMonth(currentMonth, -1) ? "btn-primary" : "btn-secondary"} href={monthHref(shiftCashMonth(currentMonth, -1))}>{tr("Last month", "الشهر الماضي")}</Link>
        <Link className={scopeParam === "all" && !dateFromParam && !dateToParam ? "btn-primary" : "btn-secondary"} href={cashHistoryHref({ ...historyFilters, scope: "all" })}>{tr("All history", "كل السجل")}</Link>
      </div>
      <form action="/cash-collections" method="get" className="flex flex-wrap items-end gap-2">
        {Object.entries(historyFilters).filter(([, value]) => Boolean(value)).map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
        <label className="min-w-0 flex-1 text-sm font-medium">{tr("Choose month", "اختر الشهر")}<input key={anchorMonth} type="month" name="month" defaultValue={anchorMonth} max={currentMonth} required className="field-input mt-1 w-full" /></label>
        <button type="submit" className="btn-primary">{tr("View month", "عرض الشهر")}</button>
      </form>
      <p className="text-xs text-slate-500">{tr("Open any record to view its available photos. Returning from a record keeps your selected period and filters.", "افتح أي سجل لعرض الصور المتاحة. عند الرجوع تبقى الفترة والفلاتر المحددة.")}</p>
    </section>
  );
  const statusHref=(status:string)=>{
    const next=new URLSearchParams();
    for(const [key,value] of Object.entries({scope:scopeParam,date_from:dateFromParam,date_to:dateToParam,machine_id:canSeeMoney?machineParam:undefined,operator_id:canSeeMoney?operatorParam:undefined,pageSize:String(pageSize),status}))if(value)next.set(key,value);
    return `/cash-collections?${next.toString()}`;
  };
  const queueLinks=<nav aria-label={tr("Cash custody stages","مراحل عهدة النقد")} className="flex flex-wrap gap-2">{[["",tr("All records","كل السجلات")],["waiting",tr("Awaiting count","بانتظار العد")],["counted",tr("Awaiting XY review","بانتظار مراجعة XY")],["reconciled",tr("Reconciled","تمت التسوية")],["voided",tr("Voided","ملغاة")]].map(([status,label])=><Link key={status} href={statusHref(status)} aria-current={(statusParam??"")===status?"page":undefined} className={(statusParam??"")===status?"btn-primary":"btn-secondary"}>{label}</Link>)}</nav>;

  if (!canSeeMoney) {
    let query = supabase
      .from("cash_removal_receipts")
      .select("cash_collection_id, operator_id, cash_bag_id, collected_at, custody_status, storage_received_at, storage_location, operator:team_members!cash_removal_receipts_operator_id_fkey(id, full_name), machine_links:cash_removal_receipt_machines(removal_type, compartments, machine:machines(id, name, machine_code, location:locations(id, name)))", { count: "exact" })
      .order("collected_at", { ascending: false });
    query = applyCustodyStatusFilter(query, statusParam);
    if (effectiveDateFrom) query = query.gte("collected_at", effectiveDateFrom);
    if (effectiveDateTo) query = query.lt("collected_at", effectiveDateTo);
    const { data, count, error } = await query.range(from, to);
    if (error) {
      console.error("[cash] Failed to load amount-free handoff queue", error);
      return <ErrorState title="Could not load storage handoffs" body="The amount-free custody receipt query failed." action={<SecondaryButton href="/cash-collections">Retry</SecondaryButton>} />;
    }
    const rows = data ?? [];
    const overdue = rows.filter((row: any) => getCashCustodyAlerts(row).length > 0).length;

    return (
      <div className="space-y-6">
        <PageHeader title="Cash Storage Handoffs" subtitle="Current removals first. Older handoffs remain available in history without being treated as today's bags." action={<SecondaryButton href={defaultCurrentMonth ? "/cash-collections?scope=all" : "/cash-collections"}>{defaultCurrentMonth ? "Older / all records" : "This month"}</SecondaryButton>} />
        {monthNavigation}
        {defaultCurrentMonth ? <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">Showing {period.label} removals only. Historical cash records were not deleted.</p> : null}
      {errorMessage ? <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{errorMessage}</div> : null}
        {successMessage ? <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{successMessage}</div> : null}
        <div className="grid gap-4 sm:grid-cols-3">
          <SectionCard><div className="text-sm text-slate-500">{tr("Matching handoffs","عمليات التسليم المطابقة")}</div><div className="mt-2 text-2xl font-semibold">{count ?? rows.length}</div></SectionCard>
          <SectionCard><div className="text-sm text-slate-500">{tr("Awaiting storage on this page","بانتظار التخزين في هذه الصفحة")}</div><div className="mt-2 text-2xl font-semibold">{rows.filter((row: any) => row.custody_status === "removed").length}</div></SectionCard>
          <SectionCard><div className="text-sm text-slate-500">{tr("Overdue on this page","المتأخرة في هذه الصفحة")}</div><div className={`mt-2 text-2xl font-semibold ${overdue ? "text-rose-700" : ""}`}>{overdue}</div></SectionCard>
        </div>
        {queueLinks}
        <section className="surface-card"><form className="grid gap-3 sm:grid-cols-4"><input type="hidden" name="pageSize" value={pageSize} />{scopeParam === "all" ? <input type="hidden" name="scope" value="all" /> : null}<select name="status" aria-label={tr("Custody stage","مرحلة العهدة")} defaultValue={statusParam ?? ""} className="field-input"><option value="">All cash</option>{custodyStatusFilters.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}</select><input name="date_from" aria-label={tr("Removal date from","تاريخ السحب من")} type="date" defaultValue={dateFromParam ?? (defaultCurrentMonth ? period.startDate : "")} className="field-input" /><input name="date_to" aria-label={tr("Removal date to","تاريخ السحب إلى")} type="date" defaultValue={dateToParam ?? (defaultCurrentMonth ? currentRange.end : "")} className="field-input" /><div className="flex gap-2"><button className="btn-primary">Filter</button><Link href="/cash-collections" className="btn-secondary">Reset</Link></div></form></section>
        {!rows.length ? <EmptyState title="No cash handoffs found" body="Sealed removals will appear here without financial amounts." /> : <>
          <MobileCardList>{rows.map((row: any) => { const alerts = getCashCustodyAlerts(row); return <MobileRecordCard key={row.cash_collection_id} className={alerts.length ? "border-amber-200 bg-amber-50/40" : ""}><div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold text-slate-900">Bag {row.cash_bag_id}</h2><p className="mt-1 text-xs text-slate-500">{machineSummary(row)}</p></div><StatusBadge status={row.custody_status} label={cashCustodyStatusLabel(row.custody_status)} /></div><div className="mt-4 grid grid-cols-2 gap-3"><MobileField label="Removed">{formatDate(row.collected_at)}</MobileField><MobileField label="Collector">{row.operator?.full_name ?? "—"}</MobileField><MobileField label="Stored">{formatDate(row.storage_received_at)}</MobileField><MobileField label="Location">{row.storage_location ?? "—"}</MobileField></div>{alerts.length ? <p className={"mt-3 text-sm font-semibold "+(alerts.some((alert) => alert.severity === "critical") ? "text-rose-700" : "text-amber-800")}>{alerts[0].label}</p> : null}<Link href={recordHref(row.cash_collection_id)} className="btn-secondary mt-4 w-full">Open handoff</Link></MobileRecordCard>; })}</MobileCardList>
          <DataTable className="hidden md:block" headers={["Bag / machines", "Collector", "Removed", "Storage", "Stage", "Alert", "Action"]}>{rows.map((row: any) => { const alerts = getCashCustodyAlerts(row); return <tr key={row.cash_collection_id}><td><div className="font-semibold">{row.cash_bag_id}</div><div className="text-xs text-slate-500">{machineSummary(row)}</div></td><td>{row.operator?.full_name ?? "—"}</td><td>{formatDate(row.collected_at)}</td><td><div>{formatDate(row.storage_received_at)}</div><div className="text-xs text-slate-500">{row.storage_location ?? "—"}</div></td><td><StatusBadge status={row.custody_status} label={cashCustodyStatusLabel(row.custody_status)} /></td><td>{alerts.length ? <span className={"font-semibold "+(alerts.some((alert) => alert.severity === "critical") ? "text-rose-700" : "text-amber-800")}>{alerts[0].label}</span> : "—"}</td><td><Link href={recordHref(row.cash_collection_id)} className="btn-secondary px-3 py-2">Open</Link></td></tr>; })}</DataTable>
          <PaginationControls basePath="/cash-collections" searchParams={params} page={page} pageSize={pageSize} totalCount={count ?? 0} itemLabel="cash handoffs" />
        </>}
      </div>
    );
  }

  const [{ data: machines }, { data: operators }] = await Promise.all([
    supabase.from("machines").select("id, name, machine_code, location:locations(id, name)").order("name"),
    supabase.from("team_members").select("id, full_name").order("full_name"),
  ]);
  let linkedIds: string[] = [];
  if (machineParam) {
    const linkedIdSet = new Set<string>();
    const chunkSize = 1_000;
    for (let offset = 0; ; offset += chunkSize) {
      const { data, error } = await supabase
        .from("cash_collection_machines")
        .select("cash_collection_id")
        .eq("machine_id", machineParam)
        .order("cash_collection_id")
        .range(offset, offset + chunkSize - 1);
      if (error) {
        console.error("[cash] Failed to load machine-linked custody batches", error);
        return <ErrorState title="Could not filter cash custody" body="The machine custody-link query failed." action={<SecondaryButton href="/cash-collections">Reset filter</SecondaryButton>} />;
      }
      const chunk = data ?? [];
      for (const row of chunk) linkedIdSet.add(String(row.cash_collection_id));
      if (chunk.length < chunkSize) break;
    }
    linkedIds = Array.from(linkedIdSet);
  }
  const applyFilters = (query: any) => {
    query = applyCustodyStatusFilter(query, statusParam);
    if (machineParam) query = linkedIds.length ? query.in("id", linkedIds) : query.eq("machine_id", machineParam);
    if (operatorParam) query = query.eq("operator_id", operatorParam);
    if (effectiveDateFrom) query = query.gte("collected_at", effectiveDateFrom);
    if (effectiveDateTo) query = query.lt("collected_at", effectiveDateTo);
    return query;
  };
  const detailSelect = "id, operator_id, collected_at, actual_cash_collected, vms_expected_cash, variance, review_status, custody_status, reconciliation_status, cash_bag_id, storage_received_at, counted_at, reconciled_at, storage_seal_condition, count_seal_condition, expected_source, expected_calculated_at, operator:team_members!cash_collections_operator_id_fkey(id, full_name), machine_links:cash_collection_machines(removal_type, expectation_metadata, machine:machines(id, name, machine_code, location:locations(id, name)))";
  const loadSummaryRows = async () => {
    const allRows: any[] = [];
    const chunkSize = 1_000;
    for (let offset = 0; ; offset += chunkSize) {
      const result = await applyFilters(
        supabase
          .from("cash_collections")
          .select("id, actual_cash_collected, vms_expected_cash, expected_source, expected_calculated_at, custody_status, reconciliation_status, collected_at, storage_received_at, counted_at, reconciled_at, storage_seal_condition, count_seal_condition")
          .order("id"),
      ).range(offset, offset + chunkSize - 1);
      if (result.error) return { data: allRows, error: result.error };
      const chunk = result.data ?? [];
      allRows.push(...chunk);
      if (chunk.length < chunkSize) return { data: allRows, error: null };
    }
  };
  const [pageResult, summaryResult] = await Promise.all([
    applyFilters(supabase.from("cash_collections").select(detailSelect, { count: "exact" }).order("collected_at", { ascending: false })).range(from, to),
    loadSummaryRows(),
  ]);
  if (pageResult.error || summaryResult.error) {
    console.error("[cash] Failed to load custody control center", pageResult.error ?? summaryResult.error);
    return <ErrorState title="Could not load cash custody" body="The custody query failed. Apply the cash-chain migration together with this application version." action={<SecondaryButton href="/cash-collections">Retry</SecondaryButton>} />;
  }
  const rows = pageResult.data ?? [];
  const summaryRows = summaryResult.data ?? [];
  const totalAvailableCash = summaryRows.filter((row: any) => ["counted", "reconciled", "banked"].includes(row.custody_status)).reduce((sum: number, row: any) => sum + Number(row.actual_cash_collected ?? 0), 0);
  const combinedPosition = combinedCashPosition(summaryRows.filter((row: any) => row.custody_status !== "voided"));
  const totalMissing = combinedPosition.missingCash;
  const unverifiedCount = summaryRows.filter((row: any) => row.custody_status !== "voided"
    && row.actual_cash_collected !== null && row.actual_cash_collected !== undefined
    && verifiedCashExpectation(row) === null).length;
  const waitingCount = summaryRows.filter((row: any) => ["removed", "in_storage"].includes(row.custody_status)).length;
  const needsCheckCount = summaryRows.filter((row: any) => row.custody_status === "counted").length;
  const unsourcedReviewCount = summaryRows.filter((row: any) =>
    row.actual_cash_collected !== null && row.reconciliation_status === "variance_review"
    && verifiedCashExpectation(row) === null).length;
  const actions = <div className="flex flex-wrap gap-2"><PrimaryButton href="/cash-collections/report">{tr("Cash closing report", "تقرير إقفال النقدية")}</PrimaryButton>{canCountCash(context) ? <><PrimaryButton href="/cash-collections/owner-reported">Finish owner-reported counts</PrimaryButton><SecondaryButton href="/cash-collections/count">Count current cash</SecondaryButton></> : null}<SecondaryButton href={defaultCurrentMonth ? "/cash-collections?scope=all" : "/cash-collections"}>{defaultCurrentMonth ? "Older / all records" : "This month"}</SecondaryButton><SecondaryButton href="/cash-collections/compare">Enter XY cash totals</SecondaryButton><SecondaryButton href="/cash-collections/interval-comparison">Advanced XY by pickup hour</SecondaryButton><SecondaryButton href="/cash-collections/action-queue">Action queue</SecondaryButton>{canRecordCashRemoval(context)?<PrimaryButton href="/cash-collections/new">Record removal</PrimaryButton>:null}</div>;

  return (
    <div className="space-y-6">
      <PageHeader title={tr("Cash Custody Control","إدارة عهدة النقد")} subtitle={tr("Track each removal, physical count and verified XY comparison without duplicating cash records.","تابع كل سحب وعدّ فعلي ومقارنة مؤكدة مع XY دون تكرار السجلات النقدية.")} action={actions} />
      {monthNavigation}
      {defaultCurrentMonth ? <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">Showing <strong>{period.label}</strong> removals. Older unresolved records are stored in history, not today&apos;s count queue.</p> : scopeParam === "all" ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Viewing all historical records, including legacy uncounted entries. A historical status does not prove that money is currently awaiting a count.</p> : null}
      {unsourcedReviewCount > 0 ? <div role="note" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        <strong>{unsourcedReviewCount} counted cash record{unsourcedReviewCount === 1 ? "" : "s"} flagged for source review without a verified XY cash expectation.</strong>
        <p className="mt-1">These cash amounts are already counted. This does NOT prove a shortage. An unnumbered electronic bag ID is not a damaged physical seal, and a missing XY source does not mean missing money. True verified discrepancies and physical printed-seal exceptions stay red.</p>
        <Link href="/operations-health" className="mt-2 inline-block font-semibold text-emerald-800 underline">Review historical cash evidence</Link>
      </div> : null}
      {errorMessage ? <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{errorMessage}</div> : null}
      {successMessage ? <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{successMessage}</div> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SectionCard><div className="text-sm text-slate-500">{tr("Counted cash in selected period","النقد المعدود للفترة المحددة")}</div><div className="mt-2 text-2xl font-semibold">{lyd(totalAvailableCash)}</div><div className="mt-1 text-xs text-slate-500">Cash totals are tied to these recorded removals, not a bank balance</div></SectionCard>
        <SectionCard><div className="text-sm text-slate-500">{tr("Net variance — verified only","صافي الفرق — المؤكد فقط")}</div><div className={`mt-2 break-words text-2xl font-semibold ${totalMissing > 0 ? "text-rose-700" : combinedPosition.overageCash > 0 ? "text-amber-800" : "text-emerald-800"}`}>{combinedPosition.batchCount ? lyd(Math.abs(combinedPosition.difference)) : "—"}</div><div className="mt-1 text-sm font-semibold">{!combinedPosition.batchCount ? tr("Unverified","غير مؤكد") : totalMissing > 0 ? tr("Net shortage","صافي العجز") : combinedPosition.overageCash > 0 ? tr("Net overage","صافي الزيادة") : tr("Balanced","مطابق")}</div><div className="mt-1 text-xs text-slate-500">{combinedPosition.batchCount ? `Expected minus counted across ${combinedPosition.batchCount} sourced and dated batches; overages offset shortages` : "No verified expected-cash comparisons for these filters"} · {unverifiedCount} counted batch{unverifiedCount === 1 ? "" : "es"} still need a formal expected-cash check (owner-entered VMS amounts are shown separately below)</div></SectionCard>
        <SectionCard><div className="text-sm text-slate-500">{tr("Uncounted removals","السحوبات غير المعدودة")}</div><div className={`mt-2 text-2xl font-semibold ${waitingCount ? "text-amber-700" : ""}`}>{waitingCount}</div><Link href={statusHref("waiting")} className="link-secondary mt-2 inline-flex text-xs">{tr("Open waiting records","عرض السجلات المعلقة")}</Link></SectionCard>
        <SectionCard><div className="text-sm text-slate-500">{tr("Formal VMS review pending","بانتظار مراجعة VMS")}</div><div className={`mt-2 text-2xl font-semibold ${needsCheckCount ? "text-amber-700" : ""}`}>{needsCheckCount}</div><Link href={statusHref("counted")} className="link-secondary mt-2 inline-flex text-xs">{tr("Open counted records","عرض النقد المعدود")}</Link></SectionCard>
      </div>
      {queueLinks}
      <section className="surface-card"><form className="grid gap-3 md:grid-cols-3 xl:grid-cols-7"><input type="hidden" name="pageSize" value={pageSize} />{scopeParam === "all" ? <input type="hidden" name="scope" value="all" /> : null}<select name="status" aria-label={tr("Custody stage","مرحلة العهدة")} defaultValue={statusParam ?? ""} className="field-input"><option value="">All cash</option>{custodyStatusFilters.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}</select><select name="machine_id" aria-label={tr("Machine","الماكينة")} defaultValue={machineParam ?? ""} className="field-input"><option value="">All machines</option>{(machines ?? []).map((machine: any) => <option key={machine.id} value={machine.id}>{formatMachineDisplayName(machine, { includeArea: true })}</option>)}</select><select name="operator_id" aria-label={tr("Collector","مسؤول السحب")} defaultValue={operatorParam ?? ""} className="field-input"><option value="">All collectors</option>{(operators ?? []).map((operator: any) => <option key={operator.id} value={operator.id}>{operator.full_name}</option>)}</select><input name="date_from" aria-label={tr("Removal date from","تاريخ السحب من")} type="date" defaultValue={dateFromParam ?? (defaultCurrentMonth ? period.startDate : "")} className="field-input" /><input name="date_to" aria-label={tr("Removal date to","تاريخ السحب إلى")} type="date" defaultValue={dateToParam ?? (defaultCurrentMonth ? currentRange.end : "")} className="field-input" /><button className="btn-primary">Filter</button><Link href="/cash-collections" className="btn-secondary">Reset</Link></form></section>
      {!rows.length ? <EmptyState title="No cash batches found" body="Record a sealed removal or change the filters." action={canRecordCashRemoval(context) ? <PrimaryButton href="/cash-collections/new">Record removal</PrimaryButton> : undefined} /> : <>
        <MobileCardList>{rows.map((row: any) => { const alerts = getCashCustodyAlerts(row); const shortage = verifiedMissingCashAmount(row); const ownerVms = savedOwnerVmsForCollection(row); const reportedDraft = ownerReportedDraft(row); return <MobileRecordCard key={row.id} className={alerts.some((alert) => alert.severity === "critical") ? "border-rose-200 bg-rose-50/30" : alerts.length ? "border-amber-200 bg-amber-50/30" : ""}><div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">Bag {row.cash_bag_id ?? row.id.slice(0, 8)}</h2><p className="mt-1 text-xs text-slate-500">{machineSummary(row)}</p></div><StatusBadge status={row.custody_status} label={cashCustodyStatusLabel(row.custody_status)} /></div><div className="mt-4 grid grid-cols-2 gap-3"><MobileField label="Counted">{money(row.actual_cash_collected)}{reportedDraft !== null ? <span className="block text-xs font-semibold text-sky-800">Reported {money(reportedDraft)} · awaiting authenticated count</span> : null}</MobileField><MobileField label="Missing">{shortage === null ? "Unverified" : money(shortage)}</MobileField><MobileField label="Removed">{formatDate(row.collected_at)}</MobileField><MobileField label="Collector">{row.operator?.full_name ?? "—"}</MobileField><MobileField label="XY cash entered">{ownerVms ? money(ownerVms.vms_cash_lyd) : "Not entered"}</MobileField></div>{ownerVms ? <p className="mt-3 text-sm font-medium text-emerald-900">XY VMS cash saved: {money(ownerVms.vms_cash_lyd)} · Counted {money(ownerVms.physical_cash_lyd)} · Difference {money(ownerVms.difference_lyd)}. Owner-entered {ownerVms.quality === "provisional" ? "(provisional)" : ""}; formal reconciliation is separate. <Link href={`/cash-collections/compare?collection=${row.id}`} className="underline">View comparison</Link></p> : null}{alerts.length ? <p className={"mt-3 text-sm font-semibold "+(alerts.some((alert) => alert.severity === "critical") ? "text-rose-700" : "text-amber-800")}>{alerts[0].label}</p> : null}<Link href={recordHref(row.id)} className="btn-secondary mt-4 w-full">{tr("Photos & details", "الصور والتفاصيل")}</Link>{isCurrentView && row.custody_status === "in_storage" && canCountCash(context) ? <Link href={`/cash-collections/count#cash-count-${row.id}`} className="btn-primary mt-2 w-full">{tr("Count this removal", "عد هذا السحب")}</Link> : null}</MobileRecordCard>; })}</MobileCardList>
        <DataTable className="hidden md:block" headers={["Bag / machines", "Collector", "Removed", "Counted", "XY cash entered", "Missing", "Stage", "Control alert", "Action"]}>{rows.map((row: any) => { const alerts = getCashCustodyAlerts(row); const shortage = verifiedMissingCashAmount(row); const ownerVms = savedOwnerVmsForCollection(row); const reportedDraft = ownerReportedDraft(row); return <tr key={row.id} className={alerts.some((alert) => alert.severity === "critical") ? "bg-rose-50/50" : alerts.length ? "border-amber-200 bg-amber-50/50" : ""}><td><div className="font-semibold">{row.cash_bag_id ?? row.id.slice(0, 8)}</div><div className="text-xs text-slate-500">{machineSummary(row)}</div></td><td>{row.operator?.full_name ?? "—"}</td><td>{formatDate(row.collected_at)}</td><td>{money(row.actual_cash_collected)}{reportedDraft !== null ? <div className="mt-1 text-xs font-semibold text-sky-800">Reported {money(reportedDraft)} · not posted to Finance</div> : null}</td><td>{ownerVms ? <div><Link href={`/cash-collections/compare?collection=${row.id}`} className="font-semibold text-emerald-800 underline">{money(ownerVms.vms_cash_lyd)}</Link><div className="text-xs text-slate-500">Owner-entered · {ownerVms.quality === "provisional" ? "provisional" : "recorded window"}</div></div> : <span className="text-slate-500">Not entered</span>}</td><td><span className={shortage && shortage > 0 ? "font-semibold text-rose-700" : ""}>{shortage === null ? "Unverified" : money(shortage)}</span></td><td><StatusBadge status={row.custody_status} label={cashCustodyStatusLabel(row.custody_status)} /></td><td>{alerts.length ? <span className={"font-semibold "+(alerts.some((alert) => alert.severity === "critical") ? "text-rose-700" : "text-amber-800")}>{alerts[0].label}</span> : "—"}</td><td><div className="flex flex-wrap gap-2"><Link href={recordHref(row.id)} className="btn-secondary px-3 py-2">{tr("Photos & details", "الصور والتفاصيل")}</Link>{isCurrentView && row.custody_status === "in_storage" && canCountCash(context) ? <Link href={`/cash-collections/count#cash-count-${row.id}`} className="btn-primary px-3 py-2">{tr("Count now", "عد الآن")}</Link> : null}</div></td></tr>; })}</DataTable>
        <PaginationControls basePath="/cash-collections" searchParams={params} page={page} pageSize={pageSize} totalCount={pageResult.count ?? 0} itemLabel="cash batches" />
      </>}
    </div>
  );
}
