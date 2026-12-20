import { VisitWrites } from "./VisitWrites";
import { redirect } from "next/navigation";
import { PaginationControls } from "@/components/PaginationControls";
import { XyAdminLiveProbe } from "@/components/XyAdminLiveProbe";
import { DataTable, EmptyState, ErrorState, PageHeader, StatusBadge, SecondaryButton } from "@/components/ui";
import { getCurrentProfile } from "@/lib/auth";
import { isOwnerAdminRole, hasRole } from "@/lib/authz";
import { cleanSearchParams, getPagination, SearchParamsRecord } from "@/lib/pagination";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { getXyVmsConfig } from "@/lib/xy-vms-api";
import { getXyWebApiConfig } from "@/lib/xy-web-api";
import { getXyLiveSalesConfig, latestXyLiveSalesHealth } from "@/lib/xy-live-sales-sync";
import { CASH_ELIGIBLE_VMS_BATCH_STATUSES } from "@/lib/vms-cash-source";
import { XY_MACHINE_ACTIVITY_PROFILES } from "@/lib/xy-stock-activity-alert-rules";
import { saveXyActivitySiteOverridesAction } from "@/lib/xy-stock-activity-actions";
import {
  syncXyAllAction,
  syncXyMachineGoodsAction,
  syncXyMachinesAction,
  syncXyMachineStatusAction,
  syncXyProductsAction,
  syncXyLiveSalesAction,
  testXyOfficialApiAction,
  testXyWebDashboardAction,
} from "@/lib/xy-vms-actions";

export const dynamic = "force-dynamic";

function formatDate(value: string | null | undefined) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function compactErrors(value: unknown) {
  const errors = Array.isArray(value) ? value : [];
  if (!errors.length) return "-";
  return errors.slice(0, 3).map(String).join(" | ");
}

type XySyncRunRow = {
  id: string;
  provider: string | null;
  sync_type: string | null;
  status: string | null;
  row_count: number | null;
  rows_imported: number | null;
  rows_updated: number | null;
  rows_skipped: number | null;
  error_count: number | null;
  message: string | null;
  errors: unknown;
  response_summary?: unknown;
  started_at: string | null;
  completed_at: string | null;
  created_at: string | null;
};

type XyEndpointSummary = {
  endpoint?: string | null;
  requestDebug?: {
    endpoint?: string | null;
    businessParams?: Record<string, unknown> | null;
    reqData?: string | null;
    timestamp?: string | null;
    maskedKey?: string | null;
    maskedSign?: string | null;
  } | null;
  httpStatus?: number | null;
  xyCode?: string | number | null;
  message?: string | null;
  dataRowCount?: number | null;
  sampleRows?: unknown;
  requestSigned?: boolean | null;
};

type XyWebDashboardSummary = {
  endpoint?: string | null;
  httpStatus?: number | null;
  success?: boolean | null;
  rowCount?: number | null;
  sampleRows?: unknown;
  message?: string | null;
  error?: string | null;
};

function connectionStatus(config: ReturnType<typeof getXyVmsConfig>) {
  if (!config.enabled) return { status: "disabled", label: "Disabled" };
  if (!config.ready) return { status: "needs_configuration", label: "Needs configuration" };
  return { status: "ready", label: "Ready" };
}

function webConnectionStatus(config: ReturnType<typeof getXyWebApiConfig>) {
  if (!config.enabled) return { status: "disabled", label: "Disabled" };
  if (!config.ready) return { status: "needs_configuration", label: "Needs configuration" };
  return { status: "ready", label: "Ready" };
}

function liveSalesConnectionStatus(
  config: ReturnType<typeof getXyLiveSalesConfig>,
  latestSaleAt: string | null,
  sourceReadVerified: boolean,
) {
  if (!config.enabled) return { status: "disabled", label: "Disabled" };
  if (!config.ready) return { status: "needs_configuration", label: "Needs configuration" };
  if (!sourceReadVerified) return { status: "needs_review", label: "Source read unverified" };
  const timestamp = Date.parse(String(latestSaleAt ?? ""));
  if (!Number.isFinite(timestamp)) return { status: "needs_review", label: "No eligible active sales" };
  const ageMs = Date.now() - timestamp;
  if (ageMs <= 48 * 60 * 60 * 1000) return { status: "completed", label: "Fresh" };
  return { status: "needs_review", label: "Stale" };
}

function SyncForm({
  action,
  label,
  primary = false,
  disabled = false,
  title,
}: {
  action: (formData?: FormData) => Promise<void>;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <form action={action}>
      <button type="submit" disabled={disabled} title={title} className={`${primary ? "btn-primary" : "btn-secondary"} inline-flex w-full items-center justify-center`}>
        <span>{label}</span>
      </button>
    </form>
  );
}

function endpointSummaries(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.values(value as Record<string, unknown>).filter((item): item is XyEndpointSummary => Boolean(item && typeof item === "object" && !Array.isArray(item)));
}

function webDashboardSummary(value: unknown): XyWebDashboardSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as XyWebDashboardSummary;
}

function officialQueryMachineSucceeded(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const summary = (value as Record<string, unknown>).queryMachine as XyEndpointSummary | undefined;
  const httpStatus = Number(summary?.httpStatus ?? 0);
  return httpStatus >= 200 && httpStatus < 300 && String(summary?.xyCode ?? "") === "1" && Number(summary?.dataRowCount ?? 0) > 0;
}

function sampleRowsText(value: unknown) {
  if (!Array.isArray(value) || !value.length) return "-";
  return JSON.stringify(value, null, 2);
}

function debugText(summary: XyEndpointSummary) {
  const debug = summary.requestDebug;
  if (!debug) return "-";
  return JSON.stringify(
    {
      endpoint: debug.endpoint ?? summary.endpoint ?? "-",
      businessParams: debug.businessParams ?? {},
      reqData: debug.reqData ?? "",
      timestamp: debug.timestamp ?? "",
      maskedKey: debug.maskedKey ?? "Not set",
      maskedSign: debug.maskedSign ?? "Not set",
    },
    null,
    2,
  );
}

export default async function AdminVmsApiPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const profile = await getCurrentProfile();
  if (!profile || !isOwnerAdminRole(profile)) redirect("/unauthorized");
  const params = cleanSearchParams(await searchParams);
  const { page, pageSize, from, to } = getPagination(params);

  const config = getXyVmsConfig();
  const webConfig = getXyWebApiConfig();
  const liveSalesConfig = getXyLiveSalesConfig();
  const status = connectionStatus(config);
  const webStatus = webConnectionStatus(webConfig);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return (
      <>
        <ErrorState title="XY VMS API unavailable" body="Supabase is not configured, so Snacky OS cannot save sync logs or snapshots." />
      </>
    );
  }

  const [
    runsResult,
    pagedRunsResult,
    productCatalogCount,
    stockSnapshotCount,
    statusSnapshotCount,
    needsReviewCount,
    mappedMachinesResult,
    liveStockMachinesResult,
    currentUnmappedRowsResult,
    pendingSlotChangesResult,
    stopSelectionSyncResult,
    xyActivityOverridesResult,
  ] = await Promise.all([
    supabase
      .from("vms_sync_runs")
      .select("id, provider, sync_type, status, row_count, rows_imported, rows_updated, rows_skipped, error_count, message, errors, response_summary, started_at, completed_at, created_at")
      .in("provider", ["xy", "xy_web"])
      .order("created_at", { ascending: false })
      .limit(25),
    supabase
      .from("vms_sync_runs")
      .select("id, provider, sync_type, status, row_count, rows_imported, rows_updated, rows_skipped, error_count, message, errors, response_summary, started_at, completed_at, created_at", { count: "exact" })
      .in("provider", ["xy", "xy_web"])
      .order("created_at", { ascending: false })
      .range(from, to),
    supabase.from("vms_product_catalog_snapshots").select("id", { count: "exact", head: true }),
    supabase.from("vms_stock_snapshots").select("id", { count: "exact", head: true }).eq("source_provider", "xy"),
    supabase.from("vms_machine_status_snapshots").select("id", { count: "exact", head: true }),
    supabase.from("vms_product_mappings").select("id", { count: "exact", head: true }).eq("match_status", "needs_review"),
    supabase.from("machines").select("id,name,machine_code,vms_machine_id,status,vms_last_synced_at,vms_online_status").not("vms_machine_id","is",null).order("name"),
    supabase.from("latest_vms_stock_by_slot").select("machine_id,slot_code,captured_at").eq("source_provider","xy").order("captured_at",{ascending:false}).limit(5000),
    supabase.from("latest_vms_stock_by_slot").select("vms_product_id").eq("source_provider","xy").not("vms_product_id","is",null).limit(5000),
    supabase.from("xy_pending_slot_changes").select("machine_id,slot_code,status,last_error,created_at,updated_at,verified_at").order("updated_at",{ascending:false}).limit(200),
    supabase.from("xy_stop_quantity_syncs").select("machine_id,slot_code,status,last_error,created_at,updated_at,verified_at").order("updated_at",{ascending:false}).limit(200),
    supabase.from("xy_stock_activity_site_overrides").select("machine_id,excluded_dates,pause_through,min_window_hours,min_expected_units"),
  ]);

  const loadError =
    runsResult.error ??
    pagedRunsResult.error ??
    productCatalogCount.error ??
    stockSnapshotCount.error ??
    statusSnapshotCount.error ??
    needsReviewCount.error ??
    mappedMachinesResult.error ??
    liveStockMachinesResult.error ??
    currentUnmappedRowsResult.error ??
    pendingSlotChangesResult.error ??
    stopSelectionSyncResult.error ??
    xyActivityOverridesResult.error;

  if (loadError) {
    console.error("[xy-vms-admin] Failed to load XY sync dashboard", loadError);
    return (
      <>
        <ErrorState title="Could not load XY VMS API dashboard" body="Run the latest Supabase migrations, then refresh this page." />
      </>
    );
  }

  const [eligibleCashRawResult, deletedCashRawResult, quarantinedCashRawResult, orphanCashRawResult] = await Promise.all([
    supabase.from("vms_transactions_raw")
      .select("id, batch:vms_import_batches!inner(id)", { count: "exact", head: true })
      .in("batch.status", [...CASH_ELIGIBLE_VMS_BATCH_STATUSES])
      .is("batch.deleted_at", null),
    supabase.from("vms_transactions_raw")
      .select("id, batch:vms_import_batches!inner(id)", { count: "exact", head: true })
      .eq("batch.status", "deleted"),
    supabase.from("vms_transactions_raw")
      .select("id, batch:vms_import_batches!inner(id)", { count: "exact", head: true })
      .in("batch.status", ["draft", "failed", "cancelled", "canceled", "previewed", "disabled"]),
    supabase.from("vms_transactions_raw")
      .select("id", { count: "exact", head: true })
      .is("import_batch_id", null),
  ]);
  const eligibleCashRawRows = !eligibleCashRawResult.error && typeof eligibleCashRawResult.count === "number"
    ? eligibleCashRawResult.count : null;
  const deletedCashRawRows = !deletedCashRawResult.error && typeof deletedCashRawResult.count === "number"
    ? deletedCashRawResult.count : null;
  const quarantinedCashRawRows = !quarantinedCashRawResult.error && typeof quarantinedCashRawResult.count === "number"
    ? quarantinedCashRawResult.count : null;
  const orphanCashRawRows = !orphanCashRawResult.error && typeof orphanCashRawResult.count === "number"
    ? orphanCashRawResult.count : null;
  const liveSalesHealth = await latestXyLiveSalesHealth();
  const liveSalesStatus = liveSalesConnectionStatus(liveSalesConfig, liveSalesHealth.latestSaleAt, liveSalesHealth.sourceReadVerified);
  const runs = (runsResult.data ?? []) as XySyncRunRow[];
  const pagedRuns = (pagedRunsResult.data ?? []) as XySyncRunRow[];
  const lastCompleted = runs.find((run) => run.provider === "xy" && !String(run.sync_type ?? "").startsWith("test_") && run.completed_at);
  const latestOfficialTest = runs.find((run) => run.provider === "xy" && run.sync_type === "test_official");
  const latestOfficialEndpointSummaries = endpointSummaries(latestOfficialTest?.response_summary);
  const officialTestPassed = officialQueryMachineSucceeded(latestOfficialTest?.response_summary);
  const syncDisabled = !config.ready || !officialTestPassed;
  const syncDisabledTitle = !config.ready ? "Complete the server-side official XY configuration first." : "Run a successful official queryMachine test first.";
  const mappedMachines=(mappedMachinesResult.data??[]) as Array<{id:string;name:string;machine_code:string;vms_machine_id:string|null;status:string|null;vms_last_synced_at:string|null;vms_online_status:string|null}>;
  const liveStockRows=(liveStockMachinesResult.data??[]) as Array<{machine_id:string|null;slot_code:string|null;captured_at:string|null}>;
  const liveStockMachineIds=new Set(liveStockRows.map(row=>String(row.machine_id??"")).filter(Boolean));
  const machinesMissingLiveStock=mappedMachines.filter(machine=>!liveStockMachineIds.has(machine.id));
  const diagnoseMissingStock=(machine:(typeof mappedMachines)[number])=>{
    if(!machine.vms_last_synced_at)return "Not returned by current official XY machine sync — verify or remove stale local XY link.";
    if(String(machine.vms_online_status??"")==="0")return "Returned by XY but currently offline and has no configured stock lanes in the active snapshot.";
    return "Returned by XY but no usable configured stock lanes were present in the active snapshot.";
  };
  const latestXyStockAt=liveStockRows[0]?.captured_at??null;
  // A current active batch can safely preserve a previously verified selection
  // when XY reports impossible values. It MUST remain visibly stale.
  const stockFreshnessCutoff=Date.now()-60*60*1000;
  const staleStockRows=liveStockRows.filter(row=>{
    const timestamp=Date.parse(String(row.captured_at??""));
    return !Number.isFinite(timestamp)||timestamp<stockFreshnessCutoff;
  });
  const staleStockMachines=new Set(staleStockRows.map(row=>String(row.machine_id??"")).filter(Boolean));
  const staleStockNames=mappedMachines.filter(machine=>staleStockMachines.has(machine.id)).map(machine=>machine.name);
  const currentXyProductIds=Array.from(new Set((currentUnmappedRowsResult.data??[]).map((row:any)=>String(row.vms_product_id??"").trim()).filter(Boolean)));
  const {count:currentUnmappedCount}=currentXyProductIds.length?await supabase.from("vms_product_mappings").select("id",{count:"exact",head:true}).eq("match_status","needs_review").in("vms_product_id",currentXyProductIds):{count:0};
  const machineCoverageLabel=`${liveStockMachineIds.size}/${mappedMachines.length}`;
  const xySlotChangeRows=(pendingSlotChangesResult.data??[]) as Array<{machine_id:string|null;slot_code:string|null;status:string|null;last_error:string|null;created_at:string;updated_at:string|null;verified_at:string|null}>;
  const xyStopWriteRows=(stopSelectionSyncResult.data??[]) as Array<{machine_id:string|null;slot_code:string|null;status:string|null;last_error:string|null;created_at:string;updated_at:string|null;verified_at:string|null}>;
  const xyWriteRows=[...xySlotChangeRows.map(row=>({...row,kind:"Product/price"})),...xyStopWriteRows.map(row=>({...row,kind:"Price/stock"}))];
  const xyPendingWrites=xyWriteRows.filter(row=>row.status==="pending");
  const xyWriteConflicts=xyWriteRows.filter(row=>!["pending","verified"].includes(String(row.status??"")));
  const xyVerifiedWrites=xyWriteRows.filter(row=>row.status==="verified");
  const stalePendingWrites=xyPendingWrites.filter(row=>Date.now()-Date.parse(String(row.created_at??""))>30*60*1000);
  const xyWriteIssues=[...xyWriteConflicts,...stalePendingWrites].sort((a,b)=>String(b.updated_at??"").localeCompare(String(a.updated_at??""))).slice(0,10);
  const xyMachineNameById=new Map(mappedMachines.map(machine=>[machine.id,machine.name]));
  type XyActivityOverride = {
    machine_id:string;
    excluded_dates:string[]|null;
    pause_through:string|null;
    min_window_hours:number|null;
    min_expected_units:number|null;
  };
  const xyActivityOverrideByMachine=new Map(((xyActivityOverridesResult.data??[]) as XyActivityOverride[])
    .map(row=>[row.machine_id,row]));
  const xyActivityConfiguredMachines=mappedMachines
    .filter(machine=>Boolean(machine.vms_machine_id && XY_MACHINE_ACTIVITY_PROFILES[machine.vms_machine_id]));
  const latestWebTest = runs.find((run) => run.sync_type === "web_dashboard_test");
  const latestWebDashboardSummary = webDashboardSummary(latestWebTest?.response_summary);

  return (
    <>
      <PageHeader
        title="XY VMS API"
        subtitle="Server-side Xingyuan sync for machines, VMS products, aisle goods stock, and machine status."
        action={hasRole(profile,"owner")?<SecondaryButton href="/admin/photo-inspection">Test AI product recognition / اختبار التعرف بالصور</SecondaryButton>:undefined}
      />

      <div className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-6">
        <section className="surface-card">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="text-sm font-medium text-slate-500">Official API</div>
            <StatusBadge status={status.status} />
          </div>
          <div className="text-2xl font-semibold text-slate-900">{status.label}</div>
          <div className="mt-3 space-y-1 text-sm text-slate-600">
            <div className="break-all">Base URL: {config.baseUrl}</div>
            <div>Merchant: {config.maskedMerchantId}</div>
            <div>Key: {config.maskedKey}</div>
            <div>Secret: {config.secret ? "Configured" : "Not set"}</div>
            <div>Signing: {config.signingMode}</div>
          </div>
        </section>

        <section className="surface-card">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="text-sm font-medium text-slate-500">Web Fallback</div>
            <StatusBadge status={webStatus.status} />
          </div>
          <div className="text-2xl font-semibold text-slate-900">{webStatus.label}</div>
          <div className="mt-3 space-y-1 text-sm text-slate-600">
            <div>Merchant: {webConfig.maskedMerchantId}</div>
            <div>Authorization: {webConfig.maskedAuthorization}</div>
            <div>Language/channel: {webConfig.language || "-"} / {webConfig.channel || "-"}</div>
          </div>
        </section>

        <section className="surface-card">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="text-sm font-medium text-slate-500">Live Sales</div>
            <StatusBadge status={liveSalesStatus.status} label={liveSalesStatus.label} />
          </div>
          <div className="text-sm font-semibold text-slate-900">{formatDate(liveSalesHealth.latestSaleAt)}</div>
          <div className="mt-3 space-y-1 text-xs text-slate-600">
            <div>Latest eligible transaction from a non-deleted imported VMS batch</div>
            <div>Last sync: {formatDate(liveSalesHealth.latestRunAt)}</div>
            <div>Last inserted: {liveSalesHealth.latestInsertedRows}</div>
            <div>Source check: {liveSalesHealth.sourceReadVerified ? "Verified read" : "Unavailable — not zero"}</div>
          </div>
        </section>

        <section className="surface-card">
          <div className="mb-3 text-sm font-medium text-slate-500">Last Sync</div>
          <div className="text-lg font-semibold text-slate-900">{formatDate(lastCompleted?.completed_at)}</div>
          <p className="mt-3 text-sm leading-6 text-slate-500">Latest completed XY sync run saved in `vms_sync_runs`.</p>
        </section>

        <section className="surface-card">
          <div className="mb-3 text-sm font-medium text-slate-500">Imported Data</div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div><div className="text-xl font-semibold text-slate-900">{productCatalogCount.count ?? 0}</div><div className="text-xs text-slate-500">Products</div></div>
            <div><div className="text-xl font-semibold text-slate-900">{stockSnapshotCount.count ?? 0}</div><div className="text-xs text-slate-500">Stock</div></div>
            <div><div className="text-xl font-semibold text-slate-900">{statusSnapshotCount.count ?? 0}</div><div className="text-xs text-slate-500">Status</div></div>
          </div>
        </section>

        <section className="surface-card">
          <div className="mb-3 text-sm font-medium text-slate-500">Needs Review</div>
          <div className="text-2xl font-semibold text-slate-900">{needsReviewCount.count ?? 0}</div>
          <p className="mt-3 text-sm leading-6 text-slate-500">Unmatched VMS products are kept for mapping instead of being dropped.</p>
        </section>
      </div>

      <section className="surface-card mb-6" id="cash-transaction-integrity">
        <h2 className="text-base font-semibold text-slate-900">Cash transaction-source integrity</h2>
        <p className="mt-1 text-sm text-slate-600">These are read-only raw transaction counts, not revenue totals. Cash reconciliation can only use rows linked to imported, non-deleted source batches; an imported batch still needs its transaction dates, machine mapping and payment methods checked.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-xs text-slate-500">Raw rows in eligible import batches</div>
            <strong className="mt-1 block text-2xl">{eligibleCashRawRows === null ? "Unverified" : eligibleCashRawRows.toLocaleString("en-US")}</strong>
            <div className="mt-1 text-xs text-slate-600">Eligibility alone does not confirm complete sales coverage</div>
          </div>
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-xs text-slate-500">Raw rows in deleted import batches</div>
            <strong className="mt-1 block text-2xl">{deletedCashRawRows === null ? "Unverified" : deletedCashRawRows.toLocaleString("en-US")}</strong>
            <div className="mt-1 text-xs text-slate-600">Retained for audit, excluded from cash calculations</div>
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <div className="text-xs text-amber-900">Raw rows in unfinished or failed batches</div>
            <strong className="mt-1 block text-2xl">{quarantinedCashRawRows === null ? "Unverified" : quarantinedCashRawRows.toLocaleString("en-US")}</strong>
            <p className="mt-1 text-xs text-amber-900">Draft, failed, cancelled, previewed or disabled source batches. These cannot be trusted as cash sales.</p>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <div className="text-xs text-amber-900">Raw rows missing a source batch</div>
            <strong className="mt-1 block text-2xl">{orphanCashRawRows === null ? "Unverified" : orphanCashRawRows.toLocaleString("en-US")}</strong>
            <p className="mt-1 text-xs text-amber-900">Rows without import provenance must never be counted as verified sales.</p>
          </div>
        </div>
        {(quarantinedCashRawRows !== null && quarantinedCashRawRows > 0)
          || (orphanCashRawRows !== null && orphanCashRawRows > 0) ? (
          <div role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            Some raw transactions are retained in incomplete or unidentified imports. Investigate their batch history and original report before retrying; never reassign hashes or activate incomplete rows automatically.
          </div>
        ) : null}
        {eligibleCashRawRows === 0 && deletedCashRawRows !== null && deletedCashRawRows > 0 ? (
          <div role="alert" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            No raw transactions currently qualify as a cash source, although deleted imports retain history. Do not reactivate or reassign deleted records automatically; review the original deletion and import evidence first.
          </div>
        ) : eligibleCashRawRows === null || deletedCashRawRows === null || quarantinedCashRawRows === null || orphanCashRawRows === null ? (
          <p role="alert" className="mt-4 text-sm text-amber-900">Transaction batch eligibility could not be verified. Do not interpret missing counts as zero.</p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-4 text-sm">
          <a href="/vms-import" className="font-medium underline underline-offset-2">Review VMS import history</a>
          <a href="/cash-collections/action-queue" className="font-medium underline underline-offset-2">Review cash exceptions</a>
        </div>
      </section>

      <section className="surface-card mb-6">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Live XY Connection Health</h2>
            <p className="mt-1 text-sm leading-6 text-slate-500">Operational coverage from the active verified XY stock snapshot. This does not trigger a sync.</p>
          </div>
          <StatusBadge status={machinesMissingLiveStock.length || staleStockRows.length ? "needs_review" : "completed"} />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">XY-linked machines</div><strong className="mt-1 block text-2xl">{mappedMachines.length}</strong></div>
          <div className="rounded-xl border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">Live stock coverage</div><strong className="mt-1 block text-2xl">{machineCoverageLabel}</strong></div>
          <div className="rounded-xl border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">Latest verified stock</div><strong className="mt-1 block text-sm">{formatDate(latestXyStockAt)}</strong></div>
        </div>
        {staleStockRows.length ? <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <strong className="text-amber-950">Stale XY selections: {staleStockRows.length}</strong>
          <p className="mt-1 text-sm text-amber-900">The following machines include values older than one hour. These are last-verified readings, NOT current XY inventory. Inspect the actual XY lane quantities and capacities before using them for refill decisions: {staleStockNames.join(", ") || "Unknown machine"}.</p>
        </div> : null}
        {machinesMissingLiveStock.length ? <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <div className="font-semibold text-amber-950">Machines without usable stock in the active XY snapshot</div>
          <div className="mt-3 grid gap-2 md:grid-cols-2">{machinesMissingLiveStock.map(machine=><div key={machine.id} className="rounded-lg border border-amber-200 bg-white p-3"><div className="font-medium">{machine.name}</div><div className="text-xs text-slate-500">{machine.machine_code} · XY {machine.vms_machine_id??"-"} · {machine.status??"-"}</div><div className="mt-2 text-xs font-medium text-amber-800">{diagnoseMissingStock(machine)}</div></div>)}</div>
          <p className="mt-3 text-xs text-amber-800">Check whether these machines are newly added/empty, no longer present in XY, or returning only unconfigured lanes before changing their Snacky status.</p>
        </div>:null}
        {(currentUnmappedCount??0)>0?<div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4"><div><strong>XY products need mapping: {currentUnmappedCount} current XY lane product{currentUnmappedCount===1?"":"s"}</strong><p className="mt-1 text-xs text-amber-800">{Math.max(0,(needsReviewCount.count??0)-(currentUnmappedCount??0))} catalog-only/unused mapping entries are not blocking current operations.</p></div><a className="btn-secondary" href="/vms-mappings?status=needs_review">Review current mappings</a></div>:null}
      </section>

      <section className="surface-card mb-6">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">XY Route Write Verification</h2>
            <p className="mt-1 text-sm text-slate-500">A saved selection is only queued until XY confirms it by read-back. Counts cover the latest 200 records from each queue.</p>
          </div>
          <StatusBadge status={xyWriteIssues.length ? "needs_review" : xyWriteRows.length ? "completed" : "needs_review"} />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 p-3"><div className="text-xs text-slate-500">Pending XY writes</div><strong className="text-xl">{xyPendingWrites.length}</strong></div>
          <div className="rounded-xl border border-slate-200 p-3"><div className="text-xs text-slate-500">Verified by XY read-back</div><strong className="text-xl">{xyVerifiedWrites.length}</strong></div>
          <div className="rounded-xl border border-slate-200 p-3"><div className="text-xs text-slate-500">Conflicts / rejected</div><strong className="text-xl">{xyWriteConflicts.length}</strong></div>
        </div>
        <VisitWrites />
        {!xyWriteRows.length ? <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">No route writes have been recorded yet. Bidirectional XY writes are implemented but not production-verified.</p> : null}
        {xyWriteIssues.length ? <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <strong className="text-amber-950">XY selection writes needing review</strong>
          <div className="mt-2 space-y-2">{xyWriteIssues.map((row,index)=><div key={index} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
            <div className="font-medium">{xyMachineNameById.get(String(row.machine_id??""))??"Unknown machine"} · Selection {row.slot_code??"-"} · {row.kind} · {row.status??"unknown"}</div>
            <div className="mt-1 text-xs text-slate-600">{formatDate(row.updated_at)}</div>
            <div className="mt-1 text-xs text-amber-900">{row.last_error??"Queued for over 30 minutes without XY read-back verification."}</div>
          </div>)}</div>
        </div> : null}
      </section>

      <XyAdminLiveProbe machines={mappedMachines.map(machine=>({id:machine.id,name:machine.name,machineCode:machine.machine_code}))} />

      <section className="surface-card mb-6">
        <h2 className="text-base font-semibold text-slate-900">Machine-specific Activity Warnings</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">
          These alerts infer unusual inactivity from verified XY inventory decreases, NOT confirmed transactions.
          Hospitals are monitored more urgently. Campus warnings respect daytime and usual active weekdays;
          shopping sites are compared with historical same-weekday demand. You can tune each machine,
          exclude holidays, or pause warnings without affecting any machine settings.
        </p>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          {xyActivityConfiguredMachines.map(machine=>{
            const base=XY_MACHINE_ACTIVITY_PROFILES[String(machine.vms_machine_id)];
            const override=xyActivityOverrideByMachine.get(machine.id);
            const hourDescription=Object.entries(base.open)
              .map(([day,hours])=>hours?`${["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][Number(day)]} ${hours[0]}–${hours[1]}`:"")
              .join(" · ");
            return <form action={saveXyActivitySiteOverridesAction} key={machine.id}
              className="rounded-xl border border-slate-200 bg-white p-4">
              <input type="hidden" name="machine_id" value={machine.id} />
              <div className="font-semibold text-slate-900">{machine.name}</div>
              <div className="mt-1 text-xs text-slate-500">{base.kind} · Local Tripoli time</div>
              <p className="mt-2 text-xs leading-5 text-slate-600">{hourDescription}</p>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="text-xs font-medium text-slate-700">
                  No movement for (open hours)
                  <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    name="minimum_hours" type="number" min="2" max={base.maximumHours} step="1"
                    defaultValue={override?.min_window_hours??base.minimumHours} />
                </label>
                <label className="text-xs font-medium text-slate-700">
                  Minimum typical decreases (units)
                  <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    name="minimum_expected_units" type="number" min="1" max="100" step="1"
                    defaultValue={override?.min_expected_units??base.minTypicalUnits} />
                </label>
                <label className="col-span-2 text-xs font-medium text-slate-700">
                  Pause through (inclusive)
                  <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    name="pause_through" type="date" defaultValue={override?.pause_through??""} />
                </label>
                <label className="col-span-2 text-xs font-medium text-slate-700">
                  Holiday / closed dates (comma-separated YYYY-MM-DD)
                  <textarea className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    name="closed_dates" rows={2} placeholder="2026-10-12, 2026-10-13"
                    defaultValue={(override?.excluded_dates??[]).join(", ")} />
                </label>
              </div>
              <button type="submit" className="btn-secondary mt-3 w-full">Save activity warning rules</button>
            </form>;
          })}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          If XY sales authentication becomes available, confirmed no-sales alerts remain separate from these inventory-only warnings.
          The time windows shown here are initial operating assumptions, not verified venue schedules.
        </p>
      </section>

      {!config.ready ? (
        <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          Missing server-side XY configuration: {config.missing.join(", ")}. Keep XY secrets server-only and do not use `NEXT_PUBLIC_` for them.
        </div>
      ) : null}

      {webConfig.enabled && !webConfig.ready ? (
        <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          Missing server-side XY web dashboard fallback configuration: {webConfig.missing.join(", ")}. Keep the Authorization token server-only and do not use `NEXT_PUBLIC_`.
        </div>
      ) : null}

      {!liveSalesConfig.ready ? (
        <div role="status" className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          <strong>XY transaction-level live sales is not ready</strong>
          <p className="mt-1">
            The verified XY Trade-details integration is already built, but its live-sales setting or server-only authentication is missing.
            {liveSalesConfig.missing.length ? ` Required configuration: ${liveSalesConfig.missing.join(", ")}.` : ""}
            Configure the XY web session through approved server environment settings only—never paste tokens into a browser or client-side configuration.
          </p>
          <p className="mt-2">Stock synchronization and monthly profit imports do not supply the individual paid transactions needed for a cash-removal interval. A newly configured live sync does not backfill older months automatically. Archived or deleted transaction batches are excluded from cash reconciliation even when their raw rows still exist.</p>
          <a href="/cash-collections/action-queue" className="mt-2 inline-block font-semibold underline underline-offset-2">Review affected cash reconciliations</a>
        </div>
      ) : (
        <div role="status" className="mb-6 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-800">
          <strong>XY live sales connection configured</strong>
          <p className="mt-1">Configuration is present, not proof that XY authentication or transaction completeness has been verified. Use the existing Sync Live Sales control, then inspect the returned batch and raw transaction dates.</p>
          <p className="mt-1">Current rolling request: last {liveSalesConfig.lookbackHours} hours, up to {liveSalesConfig.maxPages} pages × {liveSalesConfig.pageSize} rows. Older gaps require a separately verified historical export/backfill; this rolling sync does not reconstruct them. Deleted import batches remain excluded until their provenance and original deletion reason are independently reviewed.</p>
        </div>
      )}

      <section className="surface-card mb-6">
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Automatic XY Sync</h2>
            <p className="mt-1 text-sm leading-6 text-slate-500">Machine lanes refresh automatically for authorized planners with a shared 20-minute browser cooldown across tabs, plus the protected server scheduler. Route creation still performs its own freshness check before planning. The buttons below are emergency/manual tools only.</p>
          </div>
          <span className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Automatic</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <SyncForm action={testXyOfficialApiAction} label="Test Official Signed API" primary />
          <SyncForm action={syncXyMachinesAction} label="Sync Machines" disabled={syncDisabled} title={syncDisabled ? syncDisabledTitle : undefined} />
          <SyncForm action={syncXyProductsAction} label="Sync Products" disabled={syncDisabled} title={syncDisabled ? syncDisabledTitle : undefined} />
          <SyncForm action={syncXyMachineGoodsAction} label="Sync Machine Goods / Stock" disabled={syncDisabled} title={syncDisabled ? syncDisabledTitle : undefined} />
          <SyncForm action={syncXyMachineStatusAction} label="Sync Machine Status" disabled={syncDisabled} title={syncDisabled ? syncDisabledTitle : undefined} />
          <SyncForm action={syncXyAllAction} label="Sync All" disabled={syncDisabled} title={syncDisabled ? syncDisabledTitle : undefined} />
          <SyncForm
            action={syncXyLiveSalesAction}
            label="Sync Live Sales"
            disabled={!liveSalesConfig.ready}
            title={!liveSalesConfig.ready ? `Live sales needs: ${liveSalesConfig.missing.join(", ")}` : undefined}
          />
          <SyncForm action={testXyWebDashboardAction} label="Test Web Dashboard Fallback" />
        </div>
        <p className="mt-4 text-xs leading-5 text-slate-500">
          Official stock calls use the signed XY API. Live sales uses XY's Trade details endpoint (queryJqjymx) with a server-only dashboard session token and deduplicates into the canonical VMS transaction table. Completing this rolling import is not verification of historical cash periods; check payment types, mapping, sale dates, refunds, and reported pagination coverage before reconciling money.
        </p>
      </section>

      {latestWebTest ? (
        <section className="surface-card mb-6">
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Latest Web Dashboard Test</h2>
              <p className="mt-1 text-sm leading-6 text-slate-500">Fallback web-dashboard API check only. It logs diagnostics and does not import data.</p>
            </div>
            <StatusBadge status={latestWebTest.status} />
          </div>
          {!latestWebDashboardSummary ? (
            <EmptyState title="No web dashboard summary saved" body="Run the web dashboard test again after applying the latest code." />
          ) : (
            <DataTable headers={["Endpoint", "HTTP", "Result", "Rows", "Raw message/error", "Sample first 3 rows"]}>
              <tr>
                <td className="font-medium">{latestWebDashboardSummary.endpoint ?? "/archives/queryMerchant"}</td>
                <td>{latestWebDashboardSummary.httpStatus ?? "-"}</td>
                <td>
                  <StatusBadge status={latestWebDashboardSummary.success ? "completed" : "failed"} />
                </td>
                <td>{latestWebDashboardSummary.rowCount ?? 0}</td>
                <td>{latestWebDashboardSummary.message || latestWebDashboardSummary.error || "-"}</td>
                <td>
                  {Array.isArray(latestWebDashboardSummary.sampleRows) && latestWebDashboardSummary.sampleRows.length ? (
                    <pre className="max-h-44 max-w-xl overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs text-slate-700">
                      {sampleRowsText(latestWebDashboardSummary.sampleRows)}
                    </pre>
                  ) : "-"}
                </td>
              </tr>
            </DataTable>
          )}
        </section>
      ) : null}

      {latestOfficialTest ? (
        <section className="surface-card mb-6">
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Latest Official XY API Test</h2>
              <p className="mt-1 text-sm leading-6 text-slate-500">queryMachine diagnostics from the official API path. This test does not import data.</p>
            </div>
            <StatusBadge status={latestOfficialTest.status} />
          </div>
          {latestOfficialTest.error_count ? (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
              {compactErrors(latestOfficialTest.errors)}
            </div>
          ) : null}
          {!latestOfficialEndpointSummaries.length ? (
            <EmptyState title="No endpoint summaries saved" body="Run the official XY API test again." />
          ) : (
            <DataTable headers={["Endpoint", "HTTP", "XY code", "Message", "Rows", "Signing details", "Sample first 3 machines"]}>
              {latestOfficialEndpointSummaries.map((summary) => (
                <tr key={String(summary.endpoint ?? summary.message ?? "endpoint")}>
                  <td className="font-medium">{summary.endpoint ?? "-"}</td>
                  <td>{summary.httpStatus ?? "-"}</td>
                  <td>{summary.xyCode ?? "-"}</td>
                  <td>{summary.message ?? "-"}</td>
                  <td>{summary.dataRowCount ?? 0}</td>
                  <td>
                    <pre className="max-h-44 max-w-md overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs text-slate-700">
                      {debugText(summary)}
                    </pre>
                  </td>
                  <td>
                    {Array.isArray(summary.sampleRows) && summary.sampleRows.length ? (
                      <pre className="max-h-44 max-w-xl overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs text-slate-700">
                        {sampleRowsText(summary.sampleRows)}
                      </pre>
                    ) : "-"}
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </section>
      ) : null}

      {!pagedRuns.length ? (
        <EmptyState title="No XY sync runs yet" body="Run a manual sync to create the first server-side log." />
      ) : (
        <>
          <DataTable headers={["Started", "Provider", "Type", "Status", "Rows", "Imported", "Updated", "Skipped", "Errors", "Message"]}>
            {pagedRuns.map((run) => (
              <tr key={run.id}>
                <td>{formatDate(run.started_at ?? run.created_at)}</td>
                <td className="font-medium">{run.provider === "xy_web" ? "XY Web" : "XY API"}</td>
                <td className="font-medium">{String(run.sync_type ?? "").replaceAll("_", " ")}</td>
                <td><StatusBadge status={run.status} /></td>
                <td>{run.row_count ?? 0}</td>
                <td>{run.rows_imported ?? 0}</td>
                <td>{run.rows_updated ?? 0}</td>
                <td>{run.rows_skipped ?? 0}</td>
                <td>{run.error_count ? compactErrors(run.errors) : "-"}</td>
                <td>{run.message ?? "-"}</td>
              </tr>
            ))}
          </DataTable>
          <PaginationControls basePath="/admin/vms-api" searchParams={params} page={page} pageSize={pageSize} totalCount={pagedRunsResult.count ?? 0} itemLabel="sync runs" />
        </>
      )}
    </>
  );
}
