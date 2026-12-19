import { loadCashChangeNotes } from "@/lib/banknote-topup-report";
import { CashChangeNotesSummary } from "@/components/cash/CashChangeNotesSummary";
import Link from "next/link";
import Image from "next/image";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  CashCountForm,
  CashReconciliationForms,
  CashStorageReceiptForm,
  CashVarianceResolutionForm,
} from "@/components/CashCustodyForms";
import { PageHeader, SecondaryButton, SectionCard, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { getServerI18n } from "@/lib/i18n/server";
import {
  canAccessPath,
  canApproveCashVariance,
  canCountCash,
  canReceiveCashStorage,
  canReconcileCash,
  canViewFinancials,
  hasAnyRole,
} from "@/lib/authz";
import {
  calculateCashExpectation,
  confirmCashCollectionCount,
  receiveCashIntoStorage,
  reconcileCashCollection,
  resolveCashVariance,
  voidCashCollection,
} from "@/lib/cash-actions";
import { cashCustodyStatusLabel, getCashCustodyAlerts, verifiedCashExpectation, verifiedMissingCashAmount } from "@/lib/cash-custody";
import { diagnoseCashMachineExpectation } from "@/lib/cash-expectation-diagnostics";
import { lyd } from "@/lib/format";
import { formatMachineDisplayName } from "@/lib/machine-site-display";
import { CASH_EVIDENCE_BUCKET, privateStorageObjectUrl } from "@/lib/storage-buckets";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { isUnnumberedCashReference } from "@/lib/cash-handover";
import { savedOwnerVmsForCollection } from "@/lib/cash-vms-window";
import { cashCollectionReturnHref } from "@/lib/cash-current-period";

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Tripoli",
  }).format(new Date(value));
}

function money(value: number | string | null | undefined) {
  return value === null || value === undefined ? "—" : lyd(Number(value));
}

function DetailItem({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-sm text-slate-500">{label}</dt><dd className="mt-1 break-words font-medium text-slate-900">{children}</dd></div>;
}

function CustodyStages({ status }: { status: string }) {
  const stages = [
    { key: "waiting", label: "Waiting to be counted", complete: ["counted", "reconciled", "banked"].includes(status) },
    { key: "reconciled", label: status === "counted" ? "VMS check — do later" : "Counted & reconciled", complete: ["reconciled", "banked"].includes(status) },
  ];
  return (
    <ol className="grid gap-2 sm:grid-cols-2" aria-label="Cash custody stages">
      {stages.map(({ key, label, complete }, index) => {
        return (
          <li key={key} className={`rounded-lg border p-3 text-center text-sm font-semibold ${complete ? "border-emerald-200 bg-emerald-50 text-emerald-900" : status === "voided" ? "border-rose-200 bg-rose-50 text-rose-800" : "border-slate-200 bg-slate-50 text-slate-500"}`}>
            <div className="text-xs font-bold">{complete ? "✓" : index + 1}</div>
            <div className="mt-1">{label}</div>
          </li>
        );
      })}
    </ol>
  );
}

function machineSummary(machineLinks: any[]) {
  if (machineLinks.length === 1) return formatMachineDisplayName(machineLinks[0]?.machine ?? null, { includeArea: true });
  if (machineLinks.length > 1) return `${machineLinks.length} machines in one sealed batch`;
  return "Cash custody batch";
}

const eventLabels: Record<string, string> = {
  removed: "Cash removed and bag sealed",
  htmall_worker_payment: "HT Mall cash used to pay workers (reported)",
  stored: "Bag received into storage",
  counted: "Cash total counted",
  expectation_calculated: "Cash expectation calculated — VMS plus manual repair cash",
  reconciled: "Combined total reconciled",
  variance_flagged: "Owner review required",
  variance_resolved: "Variance resolved by owner/admin",
  banked: "Legacy bank deposit recorded",
  bank_deposit_voided: "Legacy bank deposit voided",
  voided: "Cash batch voided",
};

export default async function CashCollectionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; success?: string; return_to?: string }>;
}) {
  const { id } = await params;
  const messages = await searchParams;
  const profile = await getCurrentProfile();
  const { locale } = await getServerI18n();
  const tr = (en: string, ar: string) => locale === "ar" ? ar : en;
  const context = profile ? {
    id: profile.id,
    role: profile.role,
    roles: profile.roles,
    canAddProducts: profile.can_add_products,
    teamMemberId: profile.team_member_id,
    activeStatus: profile.active_status,
  } : null;
  if (!profile || !canAccessPath(context, `/cash-collections/${id}`)) redirect("/unauthorized");

  const canSeeMoney = canViewFinancials(context);
  const canReceive = canReceiveCashStorage(context);
  const canCount = canCountCash(context);
  const canReconcile = canReconcileCash(context);
  const canResolve = canApproveCashVariance(context);
  const isOwnerOrAdmin = hasAnyRole(context, ["owner", "admin"]);
  const backToList = (collectedAt: string | null | undefined) => canSeeMoney || canReceive ? cashCollectionReturnHref(messages.return_to, collectedAt) : "/operator/routes";
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) notFound();
  // Read the cash-to-stop link only after page authentication; it is shown
  // only if the caller can also read the authorized cash receipt below.
  const cashLinkAdmin = getSupabaseAdminClient();
  const cashLinkResult = cashLinkAdmin ? await cashLinkAdmin.from("route_stop_cash_receipts")
    .select("route_id,route_stop_id").eq("collection_id",id).maybeSingle() : null;
  const linkedStop = cashLinkResult?.error ? null : cashLinkResult?.data??null;

  if (!canSeeMoney) {
    const { data: receipt, error: receiptError } = await supabase
      .from("cash_removal_receipts")
      .select("cash_collection_id, operator_id, cash_bag_id, collected_at, custody_status, storage_received_at, storage_received_by, storage_location, removal_evidence_path, removal_evidence_file_name, removal_notes, operator:team_members!cash_removal_receipts_operator_id_fkey(id, full_name), receiver:team_members!cash_removal_receipts_storage_received_by_fkey(id, full_name), machine_links:cash_removal_receipt_machines(removal_type, compartments, machine:machines(id, name, machine_code, location:locations(id, name)))")
      .eq("cash_collection_id", id)
      .maybeSingle();
    if (receiptError) console.error("[cash] Failed to load amount-free custody receipt", receiptError);
    if (!receipt) notFound();
    const row: any = receipt;
    const backHref = backToList(row.collected_at);
    const machines = (row.machine_links ?? []) as any[];
    const summary = machineSummary(machines);
    const isOwnCollection = row.operator_id === profile.team_member_id;
    const mayAcknowledge = canReceive && (!isOwnCollection || isOwnerOrAdmin);
    const removalEvidenceUrl = privateStorageObjectUrl(CASH_EVIDENCE_BUCKET, row.removal_evidence_path);

    return (
      <div className="space-y-6">
        <PageHeader
          title={`Cash Bag ${row.cash_bag_id}`}
          subtitle={`${summary} — no cash amount is visible in this operational receipt.`}
          breadcrumbs={[{ label: canReceive ? "Cash Custody" : "Operations", href: backHref }, { label: row.cash_bag_id }]}
          action={<SecondaryButton href={backHref}>Back</SecondaryButton>}
        />
        {messages.error ? <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{messages.error}</div> : null}
        {messages.success ? <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{messages.success}</div> : null}
        <SectionCard><CustodyStages status={row.custody_status} /></SectionCard>
        <div className="grid gap-6 lg:grid-cols-[1fr_420px]">
          <SectionCard>
            <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Amount-free custody receipt</h2><StatusBadge status={row.custody_status} label={cashCustodyStatusLabel(row.custody_status)} /></div>
            <dl className="mt-5 grid gap-4 sm:grid-cols-2">
              <DetailItem label="Bag / seal ID">{row.cash_bag_id}</DetailItem>
              <DetailItem label="Removed at">{formatDate(row.collected_at)}</DetailItem>
              <DetailItem label="Collected by">{row.operator?.full_name ?? "—"}</DetailItem>
              <DetailItem label="Storage received at">{formatDate(row.storage_received_at)}</DetailItem>
              <DetailItem label="Received by">{row.receiver?.full_name ?? "—"}</DetailItem>
              <DetailItem label="Storage location">{row.storage_location ?? "—"}</DetailItem>
              <DetailItem label="Removal evidence">{removalEvidenceUrl ? <Link className="link-secondary" href={removalEvidenceUrl} target="_blank">Open sealed-bag photo</Link> : "—"}</DetailItem>
              <DetailItem label="Route">{linkedStop ? <Link className="link-secondary" href={`/operator/routes/${linkedStop.route_id}/stops/${linkedStop.route_stop_id}`}>Open the exact refill stop that recorded this bag</Link> : "No refill-stop link (legacy standalone removal)"}</DetailItem>
            </dl>
            <div className="mt-6">
              <div className="text-sm text-slate-500">Machines and compartments</div>
              <div className="mt-2 space-y-2">
                {machines.map((entry, index) => <div key={entry.machine?.id ?? index} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"><div className="font-semibold text-slate-900">{formatMachineDisplayName(entry.machine ?? null, { includeArea: true })}</div><div className="mt-1 text-slate-600">{entry.removal_type === "partial" ? "Partial removal" : "Fully emptied"} · {(entry.compartments ?? []).join(", ")}</div></div>)}
              </div>
            </div>
          </SectionCard>
          <SectionCard>
            <h2 className="text-lg font-semibold">Storage handoff</h2>
            {row.custody_status === "removed" && mayAcknowledge ? (
              <><p className="mt-1 text-sm text-slate-500">{isOwnCollection ? "Owner/admin self-receipt is allowed and recorded in the audit history." : "A different authorized person verifies and receives the sealed bag."}</p><CashStorageReceiptForm action={receiveCashIntoStorage} id={id} clientSubmissionId={crypto.randomUUID()} /></>
            ) : row.custody_status === "removed" && canReceive ? (
              <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">The collector cannot acknowledge their own handoff. Ask a different warehouse, supervisor, finance, owner, or admin user to receive this sealed bag.</p>
            ) : (
              <p className="mt-4 text-sm text-slate-600">{row.custody_status === "voided" ? "This receipt is voided." : "Handoff is complete. Finance continues the count and VMS check without exposing amounts here."}</p>
            )}
          </SectionCard>
        </div>
      </div>
    );
  }

  const [{ data: collection, error: collectionError }, { data: events }, { data: finance }] = await Promise.all([
    supabase
      .from("cash_collections")
      .select("id, route_id, machine_id, operator_id, collected_at, cash_period_start, cash_period_end, vms_expected_cash, manual_repair_cash_lyd, actual_cash_collected, variance, review_status, custody_status, reconciliation_status, cash_bag_id, storage_received_at, storage_received_by, storage_location, storage_seal_condition, storage_notes, counted_at, counted_by, expected_source, expected_calculated_at, reconciled_at, reconciled_by, reconciliation_note, variance_resolution, voided_at, void_reason, notes, operator:team_members!cash_collections_operator_id_fkey(id, full_name), storage_receiver:team_members!cash_collections_storage_received_by_fkey(id, full_name), counter:team_members!cash_collections_counted_by_fkey(id, full_name), reconciler:team_members!cash_collections_reconciled_by_fkey(id, full_name), machine_links:cash_collection_machines(machine_id, removal_type, compartments, removed_amount_lyd, interval_start_at, interval_end_at, expectation_status, expectation_source, expectation_metadata, vms_sales_count, manual_repair_cash_lyd, machine:machines(id, name, machine_code, location:locations(id, name)))")
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("cash_collection_events")
      .select("id, event_type, event_at, amount_lyd, seal_condition, evidence_storage_path, evidence_file_name, notes, metadata, actor:team_members!cash_collection_events_actor_team_member_id_fkey(id, full_name)")
      .eq("cash_collection_id", id)
      .order("event_at", { ascending: true }),
    supabase
      .from("financial_transactions")
      .select("id, transaction_status")
      .or(`related_cash_collection_id.eq.${id},linked_cash_collection_id.eq.${id},and(source_type.eq.cash_collection,source_id.eq.${id})`)
      .order("transaction_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (collectionError) console.error("[cash] Failed to load custody batch", collectionError);
  if (!collection) notFound();

  const row: any = collection;
  const backHref = backToList(row.collected_at);
  const machines = (row.machine_links ?? []) as any[];
  const ownerVms = savedOwnerVmsForCollection(row);
  const changeNotes=await loadCashChangeNotes([row.id]).then(m=>m.get(row.id)??null).catch(()=>undefined);
  const summary = machineSummary(machines);
  const verifiedExpectedCash = verifiedCashExpectation(row);
  const variance = verifiedExpectedCash === null || row.variance === null || row.variance === undefined ? null : Number(row.variance);
  const shortage = verifiedMissingCashAmount(row);
  const workerPayment = (events ?? []).find((event:any)=>event.event_type==="htmall_worker_payment");
  const workerPaymentAmount=workerPayment?Number(workerPayment.amount_lyd):0;
  const remainderAfterWorkerPayment=shortage===null?null:Math.max(0,Math.round((shortage-workerPaymentAmount)*100)/100);
  const alerts = getCashCustodyAlerts(row);
  const isOwnCollection = row.operator_id === profile.team_member_id;
  const mayReceive = canReceive && (!isOwnCollection || isOwnerOrAdmin);
  const status = String(row.custody_status ?? "removed");
  const removalPhotoPath = (events ?? []).find((event: any) => event.event_type === "removed" && event.evidence_storage_path)?.evidence_storage_path;
  const storagePhotoPath = [...(events ?? [])].reverse().find((event: any) => event.event_type === "stored" && event.evidence_storage_path)?.evidence_storage_path;
  const photoEvidence = [
    { label: "Photo at machine removal", path: removalPhotoPath },
    { label: "Photo when placed in storage", path: storagePhotoPath },
  ];
  const manualRepairCash = Number(row.manual_repair_cash_lyd ?? 0);
  const xyExpected = verifiedExpectedCash === null ? null : verifiedExpectedCash - manualRepairCash;
  const hasRecordedMachineAmounts = machines.length > 0 && machines.every((entry) => {
    const amount = entry.removed_amount_lyd;
    return amount !== null && amount !== undefined && Number.isFinite(Number(amount)) && Number(amount) >= 0;
  });
  const recordedMachineTotal = hasRecordedMachineAmounts
    ? machines.reduce((sum, entry) => sum + Number(entry.removed_amount_lyd), 0)
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Cash Bag ${row.cash_bag_id ?? id.slice(0, 8)}`}
        subtitle={`${summary} removed ${formatDate(row.collected_at)}. Reconciliation is always on the combined batch total.`}
        breadcrumbs={[{ label: "Cash Custody", href: backHref }, { label: row.cash_bag_id ?? id.slice(0, 8) }]}
        action={<div className="flex flex-wrap gap-2"><SecondaryButton href={backHref}>{tr("Back to collections", "العودة إلى سجل التحصيل")}</SecondaryButton>{canSeeMoney ? <><SecondaryButton href={`/cash-collections/compare?collection=${id}`}>{ownerVms ? "View saved XY cash comparison" : "Enter XY VMS cash total"}</SecondaryButton><SecondaryButton href={`/cash-collections/interval-comparison?collection=${id}`}>Advanced XY sales by hour</SecondaryButton></> : null}{canResolve && status !== "voided" ? <ConfirmDialog action={voidCashCollection} triggerLabel="Void batch" title="Void this immutable cash batch?" description="Use this only for a duplicate or invalid record. History and evidence remain." confirmLabel="Void batch" buttonClassName="btn-danger" confirmButtonClassName="btn-danger" hiddenFields={[{ name: "id", value: id }]} /> : null}</div>}
      />
      {messages.error ? <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{messages.error}</div> : null}
      {messages.success ? <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{messages.success}</div> : null}
      {ownerVms ? (
        <section aria-label="Saved owner-entered XY VMS cash comparison" className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 sm:p-5">
          <h2 className="font-bold text-emerald-950">XY VMS cash amount saved</h2>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div><div className="text-xs text-slate-600">XY successful cash sales</div><strong className="text-xl">{money(ownerVms.vms_cash_lyd)}</strong></div>
            <div><div className="text-xs text-slate-600">Physical cash counted in period</div><strong className="text-xl">{money(ownerVms.physical_cash_lyd)}</strong></div>
            <div><div className="text-xs text-slate-600">Count minus XY</div><strong className="text-xl">{money(ownerVms.difference_lyd)}</strong></div>
          </div>
          <p className="mt-3 text-sm text-slate-700">Recorded period: after {formatDate(ownerVms.start_at)} through {formatDate(ownerVms.end_at)} · {ownerVms.included_collection_ids.length} included removal(s).</p>
          <p className="mt-1 text-xs text-slate-600">Saved {formatDate(ownerVms.saved_at)} as an owner-entered {ownerVms.quality === "provisional" ? "provisional" : "recorded-window"} report. This is retained in the cash record, but does not automatically complete formal XY reconciliation or resolve custody evidence warnings.</p>
          <Link href={`/cash-collections/compare?collection=${id}`} className="mt-3 inline-block text-sm font-semibold text-emerald-800 underline">Open or update saved XY comparison</Link>
        </section>
      ) : null}
      {alerts.map((alert, index) => <div key={`${alert.label}-${index}`} className={`rounded-lg border p-4 text-sm ${alert.severity === "critical" ? "border-rose-200 bg-rose-50 text-rose-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}><div className="font-semibold">{alert.label}</div><p className="mt-1">{alert.detail}</p></div>)}

      <section className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 sm:p-5" aria-label="Identify this cash removal">
        <h2 className="text-base font-bold text-emerald-950">Identify this existing removal before counting</h2>
        <p className="mt-1 text-sm text-emerald-900">Machine: <strong>{summary}</strong> · Operator: <strong>{row.operator?.full_name ?? "Not recorded"}</strong> · Removed: <strong>{formatDate(row.collected_at)}</strong></p>
        <p className="mt-1 text-sm text-slate-600">The removal date above stays unchanged. The count is dated when saved. No duplicate machine removal is created.</p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {photoEvidence.map((item) => {
            const url = privateStorageObjectUrl(CASH_EVIDENCE_BUCKET, item.path);
            return <div key={item.label} className="min-w-0 rounded-xl border border-slate-200 bg-white p-2">
              <div className="mb-2 text-xs font-semibold text-slate-700">{item.label}</div>
              {url ? <Link href={url} target="_blank" rel="noopener noreferrer" className="block">
                <Image src={url} alt={item.label} unoptimized width={520} height={300} className="h-40 w-full rounded-lg object-contain" />
                <span className="mt-2 block text-xs font-semibold text-emerald-800">Open full photo ↗</span>
              </Link> : <p className="flex h-40 items-center justify-center rounded-lg bg-slate-50 p-2 text-center text-xs text-amber-900">Photo not recorded</p>}
            </div>;
          })}
        </div>
        <p className="mt-3 text-xs text-slate-700">Match the actual bag to both images, the machine and pickup time. An unnumbered digital reference is not a printed tamper-evident seal.</p>
      </section>
      <SectionCard><CustodyStages status={status} /></SectionCard>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SectionCard><div className="text-sm text-slate-500">{tr("Combined expected cash — XY + manual", "النقد المتوقع — XY والبيع اليدوي")}</div><div className="mt-2 text-2xl font-semibold text-slate-900">{verifiedExpectedCash === null ? tr("Not verified", "غير موثق") : money(verifiedExpectedCash)}</div><div className="mt-1 text-xs text-slate-500">{verifiedExpectedCash === null ? tr("Missing a dated source for the expected amount; not a verified shortage.", "مصدر المبلغ المتوقع غير موثق بتاريخ، ولا يُعد عجزاً مؤكداً.") : row.expected_source?.replaceAll("_", " ")}</div>{row.expected_calculated_at ? <dl className="mt-3 space-y-1 border-t border-slate-200 pt-2 text-xs"><div className="flex justify-between gap-2"><dt>{tr("XY cash", "نقد XY")}</dt><dd>{money(xyExpected)}</dd></div><div className="flex justify-between gap-2"><dt>{tr("Repair cash left in machines", "نقد الإصلاحات داخل الماكينات")}</dt><dd>{money(manualRepairCash)}</dd></div></dl> : null}</SectionCard>
        <SectionCard><div className="text-sm text-slate-500">Combined physical count</div><div className="mt-2 text-2xl font-semibold text-slate-900">{money(row.actual_cash_collected)}</div><div className="mt-1 text-xs text-slate-500">One total, never a made-up machine split</div></SectionCard>
        <SectionCard><div className="text-sm text-slate-500">Missing cash</div><div className={`mt-2 text-2xl font-semibold ${shortage && shortage > 0 ? "text-rose-700" : "text-slate-900"}`}>{shortage === null ? tr("Not verified", "غير موثق") : money(shortage)}</div><div className="mt-1 text-xs text-slate-500">{verifiedExpectedCash === null ? tr("Verify the expected-cash source before assessing differences.", "يلزم توثيق مصدر النقد المتوقع قبل حساب الفروقات.") : variance !== null && variance > 0 ? `Overage ${money(variance)}` : "Expected minus counted"}</div></SectionCard>
        <SectionCard><div className="text-sm text-slate-500">Custody status</div><div className="mt-3"><StatusBadge status={status} label={cashCustodyStatusLabel(status)} /></div><div className="mt-2 text-xs text-slate-500">Reconciliation: {String(row.reconciliation_status ?? "pending").replaceAll("_", " ")}</div></SectionCard>
      </div>
      {workerPayment ? <SectionCard>
        <h2 className="text-lg font-semibold">{tr("HT Mall worker payment","دفع العمال — HT Mall")}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <DetailItem label={tr("Reported payment from machine cash","المبلغ المسجل من نقد الماكينة")}>{money(workerPaymentAmount)}</DetailItem>
          <DetailItem label={tr("Recipient","المستلم")}>{String(workerPayment.metadata?.payee??"—")}</DetailItem>
          <DetailItem label={tr("Remaining unexplained shortage if verified","النقص المتبقي إذا تم اعتماد الدفع")}>{money(remainderAfterWorkerPayment)}</DetailItem>
        </div>
        <p className="mt-3 text-sm text-slate-600">{tr("Reported business use, not an approved deduction. The actual sealed-bag count and original variance are unchanged. Verify payment and use the documented business use resolution when appropriate.","دفع مسجل للمراجعة وليس خصماً معتمداً. العد الفعلي والفرق الأصلي دون تغيير. تحقق من الدفع ثم اعتمد سبب استخدام النقد لأغراض العمل عند الحاجة.")}</p>
        {workerPayment.metadata?.note ? <p className="mt-2 text-sm">{String(workerPayment.metadata.note)}</p> : null}
      </SectionCard>:null}
      <CashChangeNotesSummary notes={changeNotes} counted={row.actual_cash_collected===null||row.actual_cash_collected===undefined?null:Number(row.actual_cash_collected)} xy={manualRepairCash===0 ? verifiedExpectedCash : null} locale={locale} />
      {status === "counted" && verifiedExpectedCash === null ? (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" dir={locale === "ar" ? "rtl" : "ltr"}>
          <strong>{tr("Cash comparison needs source evidence", "مقارنة النقد تحتاج توثيق المصدر")}</strong>
          <p className="mt-1">{tr(
            "The physical count is saved. Use the machine diagnostics below to identify whether the VMS calculation has not run, lacks a previous full-removal baseline, or has no matching raw sales. Do not invent a period, sales amount, or split by machine.",
            "العد الفعلي محفوظ. راجع تشخيص الأجهزة أدناه لمعرفة هل لم يبدأ حساب VMS أو تنقص نقطة بداية السحب السابق أو لا توجد مبيعات خام مطابقة. لا تفترض فترة أو مبلغاً أو توزيعاً على الأجهزة.",
          )}</p>
        </div>
      ) : null}
      {manualRepairCash > 0 ? <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950" dir={locale === "ar" ? "rtl" : "ltr"}>{tr("Manual repair-sale cash was already left in these machines. It is included only for these removal intervals when the combined expectation is ready. Collecting this money is not another sale or an operator cash debt.", "نقد البيع اليدوي أثناء الإصلاح متروك مسبقاً داخل هذه الماكينات. يُحتسب لفترات الجمع هذه فقط عند اكتمال حساب المتوقع. جمعه ليس بيعاً جديداً ولا ديناً على المشغّل.")}</p> : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_430px]">
        <div className="space-y-6">
          <SectionCard>
            <h2 className="text-lg font-semibold">Custody and combined-total details</h2>
            <dl className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <DetailItem label="Bag / seal ID">{isUnnumberedCashReference(row.cash_bag_id) ? "Unnumbered physical bag (electronic reference only)" : row.cash_bag_id ?? "Legacy record"}</DetailItem>
              <DetailItem label="Removed at">{formatDate(row.collected_at)}</DetailItem>
              <DetailItem label="Collected by">{row.operator?.full_name ?? "—"}</DetailItem>
              <DetailItem label="Storage received">{formatDate(row.storage_received_at)}</DetailItem>
              <DetailItem label="Received by">{row.storage_receiver?.full_name ?? "—"}</DetailItem>
              <DetailItem label="Storage location">{row.storage_location ?? "—"}</DetailItem>
              <DetailItem label="Physical seal verification">{isUnnumberedCashReference(row.cash_bag_id) ? "No printed bag number — unverified, not observed damage" : row.storage_seal_condition ?? "Not recorded / unknown"}</DetailItem>
              <DetailItem label="Counted at">{formatDate(row.counted_at)}</DetailItem>
              <DetailItem label="Counted by">{row.counter?.full_name ?? "—"}</DetailItem>
              <DetailItem label="Cash period">{row.cash_period_start && row.cash_period_end ? `${row.cash_period_start} → ${row.cash_period_end}` : row.actual_cash_collected !== null && row.actual_cash_collected !== undefined ? "Automatic per machine from previous removal" : "—"}</DetailItem>
              <DetailItem label="Reconciled at">{formatDate(row.reconciled_at)}</DetailItem>
              <DetailItem label="Reconciled by">{row.reconciler?.full_name ?? "—"}</DetailItem>
              <DetailItem label="Finance ledger">{finance?.id ? <Link href={`/finance/transactions/${finance.id}`} className="link-secondary">Open {finance.transaction_status ?? "active"} entry</Link> : "Not posted"}</DetailItem>
              <DetailItem label="Route">{linkedStop ? <Link className="link-secondary" href={`/routes/${linkedStop.route_id}#route-cash`}>Open linked route and machine refill record</Link> : row.route_id ? <Link className="link-secondary" href={`/routes/${row.route_id}#route-cash`}>Open route reference</Link> : "Standalone collection — no route"}</DetailItem>
            </dl>
            {(row.notes || row.storage_notes || row.reconciliation_note || row.void_reason) ? <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700"><div className="font-semibold text-slate-900">Notes and resolution</div>{row.notes ? <p className="mt-2">Removal: {row.notes}</p> : null}{row.storage_notes ? <p className="mt-2">Storage: {row.storage_notes}</p> : null}{row.reconciliation_note ? <p className="mt-2">Reconciliation: {row.reconciliation_note}</p> : null}{row.variance_resolution ? <p className="mt-2">Resolution category: {row.variance_resolution.replaceAll("_", " ")}</p> : null}{row.void_reason ? <p className="mt-2 text-rose-800">Void reason: {row.void_reason}</p> : null}</div> : null}
          </SectionCard>

          <SectionCard>
            <h2 className="text-lg font-semibold">Machines included—diagnostics only</h2>
            <p className="mt-1 text-sm text-slate-500">{tr("Machine intervals establish the XY and manual cash sources. Snacky compares only their combined expected total with the one physical bag count.", "تحدد فترات الماكينات نقد XY والبيع اليدوي. يقارن سناكي إجمالي المتوقع فقط مع العد الفعلي للكيس.")}</p>
            <div className="mt-4 space-y-3">
              {machines.map((entry, index) => { const diagnosis = diagnoseCashMachineExpectation(entry, locale); return <div key={entry.machine_id ?? index} className="rounded-lg border border-slate-200 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-semibold text-slate-900">{formatMachineDisplayName(entry.machine ?? null, { includeArea: true })}</div><div className="mt-1 text-xs text-slate-500">{entry.removal_type === "partial" ? "Partial removal" : "Fully emptied"} · {(entry.compartments ?? []).join(", ")}</div></div><StatusBadge status={entry.expectation_status} /></div><div className="mt-3 text-xs text-slate-600">VMS interval: {formatDate(entry.interval_start_at)} → {formatDate(entry.interval_end_at)} · {entry.vms_sales_count ?? "—"} deduplicated sales</div>{Number(entry.manual_repair_cash_lyd ?? 0)>0 ? <p className="mt-2 text-xs font-semibold text-emerald-900">{tr("Repair cash in this interval", "نقد الإصلاحات في هذه الفترة")}: {money(entry.manual_repair_cash_lyd)}</p> : null}
                <div className={`mt-3 rounded-lg border p-3 text-xs ${diagnosis.needsAttention ? "border-amber-200 bg-amber-50 text-amber-950" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                  <div className="font-semibold">{diagnosis.heading}</div>
                  <p className="mt-1">{diagnosis.nextStep}</p>
                </div>
              </div>; })}
            </div>
          </SectionCard>

          <SectionCard>
            <h2 className="text-lg font-semibold">Immutable custody history</h2>
            <div className="mt-4 space-y-3">
              {(events ?? []).map((event: any) => {
                const evidenceUrl = privateStorageObjectUrl(CASH_EVIDENCE_BUCKET, event.evidence_storage_path);
                return <div key={event.id} className="border-s border-slate-300 ps-4"><div className="flex flex-wrap items-center justify-between gap-2"><div className="font-semibold text-slate-900">{eventLabels[event.event_type] ?? event.event_type.replaceAll("_", " ")}</div><div className="text-xs text-slate-500">{formatDate(event.event_at)}</div></div><div className="mt-1 text-sm text-slate-600">By {event.actor?.full_name ?? "system"}{event.seal_condition ? ` · Seal ${event.seal_condition}` : ""}{event.amount_lyd !== null && event.amount_lyd !== undefined ? ` · ${money(event.amount_lyd)}` : ""}</div>{event.notes ? <p className="mt-1 text-sm text-slate-600">{event.notes}</p> : null}{evidenceUrl ? <Link href={evidenceUrl} target="_blank" className="mt-1 inline-block text-sm link-secondary">Open evidence: {event.evidence_file_name ?? "file"}</Link> : null}</div>;
              })}
              {!events?.length ? <p className="text-sm text-slate-500">No custody events recorded.</p> : null}
            </div>
          </SectionCard>
        </div>

        <div className="space-y-6">
          {status === "removed" && mayReceive ? <SectionCard><div id="cash-storage-receipt"><h2 className="text-lg font-semibold">Receive into storage</h2><p className="mt-1 text-sm text-slate-500">{isOwnCollection ? "You collected this bag. As owner/admin, you can receive it into storage yourself; Snacky OS records that it was a self-receipt." : "A different person verifies the seal, photographs the handoff, and records the exact safe location."}</p>{isUnnumberedCashReference(row.cash_bag_id) ? <div className="mt-3 space-y-3"><p className="text-sm text-amber-900">This unnumbered bag uses Cash Handling's photographed storage-deposit workflow. The collector must record their actual drop-off. No new machine removal is created.</p><SecondaryButton href={`/cash-handling/deposit?id=${id}`}>Open original bag in Cash Handling</SecondaryButton></div> : <CashStorageReceiptForm action={receiveCashIntoStorage} id={id} clientSubmissionId={crypto.randomUUID()} />}</div></SectionCard> : null}
          {status === "removed" && canReceive && !mayReceive ? <SectionCard><h2 className="text-lg font-semibold">Independent handoff required</h2><p className="mt-3 text-sm text-amber-800">The collector cannot acknowledge their own storage handoff. A different authorized user must receive this bag.</p></SectionCard> : null}
          {status === "in_storage" && canCount ? <SectionCard><div id="cash-count"><h2 className="text-lg font-semibold">Count this existing cash removal</h2><p className="mt-1 text-sm text-slate-500">Physically count the contents and enter the actual total. Earlier per-machine removal declarations remain reference values, not a cash count.</p>{isUnnumberedCashReference(row.cash_bag_id) ? <div className="mt-3 space-y-3"><p className="text-sm text-amber-900">Use the protected Cash Handling receipt-and-count workflow for this enrolled bag. Verify the photos and owner-reported amount before committing.</p><SecondaryButton href={`/cash-collections/count#cash-count-${id}`}>Review reported count and finish securely</SecondaryButton></div> : <CashCountForm action={confirmCashCollectionCount} id={id} clientSubmissionId={crypto.randomUUID()} recordedMachineTotal={recordedMachineTotal} />}</div></SectionCard> : null}
          {status === "counted" && row.reconciliation_status !== "variance_review" && canReconcile ? <SectionCard><h2 className="text-lg font-semibold">{tr("Optional follow-up: compare with XY + manual cash", "متابعة اختيارية: مقارنة XY والنقد اليدوي")}</h2><p className="mt-1 text-sm text-slate-500">The cash count is already saved and available in Snacky LYD. This comparison is not required now—you can return and complete it later.</p><CashReconciliationForms calculateAction={calculateCashExpectation} reconcileAction={reconcileCashCollection} id={id} calculateSubmissionId={crypto.randomUUID()} reconcileSubmissionId={crypto.randomUUID()} /></SectionCard> : null}
          {status === "counted" && row.reconciliation_status === "variance_review" && canResolve && verifiedExpectedCash !== null ? <SectionCard><h2 className="text-lg font-semibold text-rose-800">Owner variance decision</h2><p className="mt-1 text-sm text-slate-600">Missing cash is {money(shortage)}. Verify the total and evidence before accepting a cause. “Unknown” is not a resolution.</p><CashVarianceResolutionForm action={resolveCashVariance} id={id} clientSubmissionId={crypto.randomUUID()} /></SectionCard> : null}
          {status === "counted" && row.reconciliation_status === "variance_review" && canResolve && verifiedExpectedCash === null ? <SectionCard><h2 className="text-lg font-semibold text-amber-900">{isUnnumberedCashReference(row.cash_bag_id) ? tr("Counted — unnumbered bag evidence review", "تم العد — مراجعة إثبات الكيس غير المرقم") : tr("Expected cash is not verified", "النقد المتوقع غير موثق")}</h2><p className="mt-1 text-sm text-amber-900">{isUnnumberedCashReference(row.cash_bag_id) ? tr("The physical count is already saved and posted once. An internal unnumbered reference is not a physical seal; this flag alone does not prove missing cash. Cash-only XY reconciliation remains separate.", "العد الفعلي محفوظ ومسجل مرة واحدة. المرجع الداخلي للكيس غير المرقم ليس ختمًا فعليًا، وهذا التنبيه وحده لا يثبت نقصاً نقدياً. مطابقة مبيعات XY النقدية منفصلة.") : tr("This historical variance flag has no dated expected-cash source. It is not proof of missing cash. Review the original XY report and audit the case in Data Health before any owner decision; approving a shortage here is disabled.", "هذا الفرق التاريخي بدون مصدر موثق وتاريخ لحساب النقد المتوقع، ولا يثبت وجود عجز نقدي. راجع تقرير XY الأصلي وحالة السجل في سلامة البيانات قبل الاعتماد. تم تعطيل الموافقة على العجز هنا.")}</p><div className="mt-3"><SecondaryButton href="/operations-health">{tr("Review in Data Health", "المراجعة في سلامة البيانات")}</SecondaryButton></div></SectionCard> : null}
          {["reconciled", "banked"].includes(status) ? <SectionCard><h2 className="text-lg font-semibold text-emerald-800">Counted & reconciled</h2><p className="mt-2 text-sm text-slate-600">This cash is already included in the Snacky LYD balance and is available to spend. No extra cash step is required.</p></SectionCard> : null}
          {status === "voided" ? <SectionCard><h2 className="text-lg font-semibold text-rose-800">Voided record</h2><p className="mt-2 text-sm text-slate-600">This record remains visible for audit and cannot be edited or reused.</p></SectionCard> : null}
        </div>
      </div>
    </div>
  );
}
