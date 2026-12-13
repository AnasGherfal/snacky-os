import { loadCashChangeNotes } from "@/lib/banknote-topup-report";
import { CashChangeNotesSummary } from "@/components/cash/CashChangeNotesSummary";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CashCountForm } from "@/components/CashCustodyForms";
import { EmptyState, ErrorState, PageHeader, SecondaryButton, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canAccessPath, canCountCash, canViewFinancials } from "@/lib/authz";
import { confirmCashCollectionCount } from "@/lib/cash-actions";
import { cashCountHistoryHref, cashHistoryHref, currentLibyaCashMonth, resolveCashCountMonth, shiftCashMonth, type CashCountView } from "@/lib/cash-current-period";
import { cashDateBounds } from "@/lib/finance-workspace-period";
import { getServerI18n } from "@/lib/i18n/server";
import { getPagination, type SearchParamsRecord } from "@/lib/pagination";
import { PaginationControls } from "@/components/PaginationControls";
import { CASH_EVIDENCE_BUCKET, privateStorageObjectUrl } from "@/lib/storage-buckets";

export const dynamic = "force-dynamic";

type CashToCount = {
  id: string;
  cash_bag_id: string | null;
  collected_at: string;
  custody_status: string;
  actual_cash_collected: number | string | null;
  counted_at: string | null;
  storage_seal_condition: string | null;
  operator: { full_name: string | null } | null;
  machine_links: Array<{
    machine: { name: string | null; machine_code: string | null } | null;
    expectation_metadata?: {
      owner_reported_cash_count_pending_confirmation?: {
        amount_lyd?: string | number | null;
        physical_counter_name?: string | null;
      } | null;
    } | null;
  }>;
};

function dateTime(value: string | null | undefined) {
  if (!value) return "Not recorded";
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli",
  }).format(new Date(value));
}

function Photo({
  path, label,
}: { path: string | null | undefined; label: string }) {
  const url = privateStorageObjectUrl(CASH_EVIDENCE_BUCKET, path);
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-2">
      <div className="mb-2 text-xs font-semibold text-slate-700">{label}</div>
      {url ? (
        <Link href={url} target="_blank" rel="noopener noreferrer" aria-label={`View ${label}`}>
          <Image src={url} alt={label} width={520} height={300} unoptimized
            className="h-40 w-full rounded-lg bg-white object-contain" />
          <span className="mt-1 block text-xs font-medium text-emerald-800">Open full photo ↗</span>
        </Link>
      ) : <p className="flex h-40 items-center justify-center rounded-lg bg-white p-3 text-center text-xs text-amber-800">No photo recorded for this step</p>}
    </div>
  );
}

export default async function CashCountCurrentMonthPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const profile = await getCurrentProfile();
  const context = profile ? {
    id: profile.id, role: profile.role, roles: profile.roles,
    teamMemberId: profile.team_member_id, activeStatus: profile.active_status,
    canAddProducts: profile.can_add_products,
  } : null;
  if (!profile || !canAccessPath(context, "/cash-collections") ||
      !canCountCash(context) || !canViewFinancials(context)) redirect("/unauthorized");
  const db = await getAuthenticatedSupabaseServerClient();
  if (!db) return <ErrorState title="Cash count unavailable" body="Could not open your signed-in cash records." />;

  const period = currentLibyaCashMonth();
  const params = await searchParams;
  const single = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const { current, selected, view, range } = resolveCashCountMonth(single(params.month), single(params.view));
  const { locale } = await getServerI18n();
  const tr = (en: string, ar: string) => locale === "ar" ? ar : en;
  const label = new Intl.DateTimeFormat(locale === "ar" ? "ar-LY" : "en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(range.start + "T12:00:00Z"));
  const dateBounds = cashDateBounds(range.start, range.end);
  const start = dateBounds.from!;
  const end = dateBounds.toExclusive!;
  const { page, pageSize, from, to } = getPagination(params);
  const href = (month: string, selectedView: CashCountView) => cashCountHistoryHref({ month, view: selectedView, pageSize: String(pageSize) });
  const listHref = cashCountHistoryHref({ month: selected, view, page: view === "waiting" ? undefined : String(page), pageSize: String(pageSize) });
  const detailHref = (id: string) => `/cash-collections/${id}?${new URLSearchParams({ return_to: listHref })}`;
  const periodQuery = () => db.from("cash_collections").select("id", { count: "exact", head: true })
    .is("voided_at", null).gte("collected_at", start).lt("collected_at", end);
  let query = db.from("cash_collections")
    .select("id,cash_bag_id,collected_at,custody_status,actual_cash_collected,counted_at,storage_location,storage_received_at,storage_seal_condition,operator:team_members!cash_collections_operator_id_fkey(full_name),machine_links:cash_collection_machines(expectation_metadata,machine:machines(name,machine_code))", { count: "exact" })
    .is("voided_at", null)
    .gte("collected_at", start).lt("collected_at", end)
    .order("collected_at", { ascending: false }).order("id", { ascending: false });
  if (view === "waiting") query = query.is("actual_cash_collected", null).in("custody_status", ["removed", "in_storage"]);
  if (view === "counted") query = query.not("actual_cash_collected", "is", null).in("custody_status", ["counted", "reconciled", "banked"]);
  const [{ data, error, count }, readyResult, removedResult, countedResult] = await Promise.all([
    view === "waiting" ? query.limit(100) : query.range(from, to),
    periodQuery().is("actual_cash_collected", null).eq("custody_status", "in_storage"),
    periodQuery().is("actual_cash_collected", null).eq("custody_status", "removed"),
    periodQuery().not("actual_cash_collected", "is", null).in("custody_status", ["counted", "reconciled", "banked"]),
  ]);
  if (error || readyResult.error || removedResult.error || countedResult.error) {
    console.error("[cash-count] Could not load uncounted removals", error);
    return <ErrorState title="Cash count unavailable" body="Could not verify the existing cash removal records. No amount was changed." />;
  }
  if (view === "waiting" && count !== null && count !== undefined && (data ?? []).length !== count)
    return <ErrorState title="Cash count list incomplete" body="Some waiting removals were not loaded. No counts were changed. Use Cash Custody to review the full list." />;
  const rows = (data ?? []) as unknown as CashToCount[];
  const ids = rows.map((row) => String(row.id));
  const changeNotes = await loadCashChangeNotes(ids).catch(()=>null);
  const [receipts, events] = ids.length ? await Promise.all([
    db.from("cash_removal_receipts").select("cash_collection_id,removal_evidence_path").in("cash_collection_id", ids),
    db.from("cash_collection_events").select("cash_collection_id,event_type,evidence_storage_path,event_at")
      .in("cash_collection_id", ids).in("event_type", ["removed", "stored"]).order("event_at", { ascending: false }),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (receipts.error || events.error)
    return <ErrorState title="Photos unavailable" body="Cash evidence could not be loaded. No counts were changed; retry before identifying physical bags." />;

  const receiptByCollection = new Map((receipts.data ?? []).map((r) => [r.cash_collection_id, r.removal_evidence_path]));
  const latestStoragePhoto = new Map<string, string>();
  const removalEventPhoto = new Map<string, string>();
  for (const event of events.data ?? []) {
    if (!event.evidence_storage_path) continue;
    if (event.event_type === "stored" && !latestStoragePhoto.has(event.cash_collection_id))
      latestStoragePhoto.set(event.cash_collection_id, event.evidence_storage_path);
    if (event.event_type === "removed" && !removalEventPhoto.has(event.cash_collection_id))
      removalEventPhoto.set(event.cash_collection_id, event.evidence_storage_path);
  }

  const sorted = view === "waiting" ? rows.sort((a, b) => {
    const byStage = Number(b.custody_status === "in_storage") - Number(a.custody_status === "in_storage");
    return byStage || Date.parse(b.collected_at) - Date.parse(a.collected_at);
  }) : rows;
  const ready = readyResult.count ?? 0;
  const toReceive = removedResult.count ?? 0;
  const counted = countedResult.count ?? 0;
  const isCurrentMonth = selected === period.startDate.slice(0, 7);
  const previous = shiftCashMonth(selected, -1);
  const lastMonth = shiftCashMonth(current, -1);

  return (
    <div className="space-y-6">

      <PageHeader title={isCurrentMonth ? tr("Count cash — this month", "عد نقدية هذا الشهر") : tr("Count cash & review history", "عد النقد ومراجعة السجل")}
        subtitle={`${label}: ${tr("Review original cash removals and their photos. Record actual cash only once, against the existing bag.", "راجع السحوبات الأصلية وصورها. سجل العد الفعلي مرة واحدة للكيس الموجود.")}`}
        action={<div className="flex flex-wrap gap-2"><Link className="btn-primary" href="/cash-collections/report">{tr("Cash closing report", "تقرير إقفال النقدية")}</Link><SecondaryButton href="/cash-collections/owner-reported">{tr("Finish Anas reported counts", "إكمال عدّ النقد المبلّغ عنه")}</SecondaryButton><SecondaryButton href={cashHistoryHref({ month: selected })}>{tr("Cash custody", "عهدة النقد")}</SecondaryButton></div>} />
      <section aria-label={tr("Cash count month and history", "شهر عد النقد والسجل")} className="surface-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><h2 className="text-lg font-bold">{label}</h2><p className="text-xs text-slate-600">{tr("Removal month · Libya time", "شهر السحب · توقيت ليبيا")}</p></div>
          <div className="flex flex-wrap gap-2">
            <Link className="btn-secondary" href={href(previous, view)}>{tr("Previous month", "الشهر السابق")}</Link>
            {selected < current ? <Link className="btn-secondary" href={href(shiftCashMonth(selected, 1), view)}>{tr("Next month", "الشهر التالي")}</Link> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className={isCurrentMonth && view === "waiting" ? "btn-primary" : "btn-secondary"} href={href(current, "waiting")}>{tr("This month", "هذا الشهر")}</Link>
          <Link className={selected === lastMonth && view === "all" ? "btn-primary" : "btn-secondary"} href={href(lastMonth, "all")}>{tr("Last month", "الشهر الماضي")}</Link>
          <Link className="btn-secondary" href={cashHistoryHref({ scope: "all" })}>{tr("All history", "كل السجل")}</Link>
        </div>
        <form method="get" action="/cash-collections/count" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="view" value="all" />
          <input type="hidden" name="pageSize" value={pageSize} />
          <label className="min-w-0 flex-1 text-sm font-medium">{tr("Choose month", "اختر الشهر")}<input key={selected} type="month" name="month" min="2000-01" max={current} defaultValue={selected} required className="field-input mt-1 w-full" /></label>
          <button type="submit" className="btn-primary">{tr("View month", "عرض الشهر")}</button>
        </form>
        <nav aria-label={tr("Cash records view", "عرض السجلات النقدية")} className="flex flex-wrap gap-2 border-t border-slate-200 pt-3">
          {([["waiting", tr("Awaiting count", "بانتظار العد")], ["counted", tr("Counted", "تم العد")], ["all", tr("All collections & photos", "كل السحوبات والصور")]] as const).map(([key, name]) =>
            <Link key={key} aria-current={view === key ? "page" : undefined} href={href(selected, key)} className={view === key ? "btn-primary" : "btn-secondary"}>{name}</Link>)}
        </nav>
        {!isCurrentMonth ? <p className="text-xs text-amber-900">{tr("Historical view: a past uncounted record is not proof that cash is still missing. Verify the original bag before recording anything.", "عرض سابق: وجود سجل قديم غير معدود لا يثبت نقص النقد. تحقق من الكيس الأصلي قبل التسجيل.")}</p> : null}
      </section>
      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4"><div className="text-sm font-medium text-emerald-900">{tr("In storage · ready for physical count", "في المخزن · جاهز للعد الفعلي")}</div><div className="mt-1 text-3xl font-bold">{ready}</div></div>

        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4"><div className="text-sm font-medium text-amber-900">{tr("Removed · storage receipt needed", "تم السحب · يحتاج إثبات التخزين")}</div><div className="mt-1 text-3xl font-bold">{toReceive}</div></div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4"><div className="text-sm font-medium text-slate-700">{tr("Counted collections", "السحوبات المعدودة")}</div><div className="mt-1 text-3xl font-bold">{counted}</div><Link className="link-secondary text-sm" href={href(selected, "counted")}>{tr("View counted photos", "عرض صور السحوبات المعدودة")}</Link></div>
      </section>
      <p className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950">
        Check the physical bag against the machine, pickup time and both photos before saving. A digital UNNUMBERED reference is not a printed seal. The original removal date stays unchanged; the actual count is dated when you save it. Any XY comparison is separate.
      </p>
      {!rows.length ? <EmptyState title={tr("No matching removals", "لا توجد سحوبات مطابقة")} body={tr("Choose another month or switch to All collections & photos to review counted records.", "اختر شهراً آخر أو اعرض كل السحوبات والصور لمراجعة السجلات المعدودة.")} /> : null}
      <div className="space-y-5">
        {sorted.map((row) => {
          const bagLabel = String(row.cash_bag_id ?? "").startsWith("UNNUMBERED_") ? "Unnumbered physical bag" : row.cash_bag_id || "No printed bag reference";
          const machines = (row.machine_links ?? []).map((item) => item.machine?.name || item.machine?.machine_code).filter(Boolean);
          const removalPath = receiptByCollection.get(row.id) ?? removalEventPhoto.get(row.id);
          const storagePath = latestStoragePhoto.get(row.id);
          const operator = row.operator?.full_name ?? "Not recorded";
          const provisionalReport = row.machine_links?.length === 1
            ? row.machine_links[0]?.expectation_metadata?.owner_reported_cash_count_pending_confirmation
            : null;
          const provisionalRaw = provisionalReport?.amount_lyd;
          const provisionalAmount = provisionalRaw === null || provisionalRaw === undefined
            ? null : Number(provisionalRaw);
          const validProvisionalAmount = provisionalAmount !== null && Number.isFinite(provisionalAmount)
            && provisionalAmount >= 0 && provisionalAmount <= 9999999
            ? provisionalAmount.toFixed(2) : null;

          const isUnnumberedEnrolledBag = String(row.cash_bag_id ?? "").startsWith("UNNUMBERED_");
          const awaitingPhysicalCount = row.actual_cash_collected === null && (row.custody_status === "removed" || row.custody_status === "in_storage");
          const confirmed = row.actual_cash_collected !== null && row.actual_cash_collected !== undefined && ["counted", "reconciled", "banked"].includes(row.custody_status);
          const receiveHref = `/cash-handling/receive?id=${encodeURIComponent(row.id)}${validProvisionalAmount ? `&reported_amount=${encodeURIComponent(validProvisionalAmount)}` : ""}`;
          return (
            <section key={row.id} id={`cash-count-${row.id}`} className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-950">{machines.join(" + ") || "Machine not linked"}</h2>
                  <p className="mt-1 text-sm text-slate-600">Removed by <strong>{operator}</strong> · {dateTime(row.collected_at)} (Libya time)</p>
                  <p className="mt-1 text-xs text-slate-500">{bagLabel} · Existing removal</p>
                </div>
                <StatusBadge status={row.custody_status} />
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <Photo path={removalPath} label="Photo when removed" />
                <Photo path={storagePath} label="Photo in storage" />
              </div>
              {awaitingPhysicalCount && validProvisionalAmount ? <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950" role="note">
                <strong>Owner-reported physical count: {validProvisionalAmount} LYD</strong>
                <p className="mt-1">Reported counter: {provisionalReport?.physical_counter_name ?? "Not recorded"}.
                  This figure is saved as a draft reference only. It has not yet been posted as a counted Finance transaction. Confirm against the original bag before finalizing.</p>
              </div> : null}
              <CashChangeNotesSummary notes={changeNotes===null?undefined:changeNotes.get(row.id)??null} counted={row.actual_cash_collected===null?null:Number(row.actual_cash_collected)} locale={locale} />
              {confirmed ? (
                <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <div className="text-sm font-semibold text-emerald-900">{tr("Actual cash already counted", "النقد المعدود فعلياً")}</div>
                  <div className="mt-1 text-2xl font-bold text-emerald-950" dir="ltr">{Number(row.actual_cash_collected).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} LYD</div>
                  <p className="mt-1 text-xs text-emerald-900">{tr("Counted at", "تاريخ العد")}: {dateTime(row.counted_at)} · {tr("Review only — no second count", "للمراجعة فقط — لا عد مكرر")}</p>
                </div>
              ) : awaitingPhysicalCount && row.custody_status === "in_storage" ? (
                <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                  <h3 className="text-base font-bold text-emerald-950">Record the count on this existing removal</h3>
                  <p className="mt-1 text-sm text-emerald-900">Verify the physical cash and its matching removal. A completed count posts exactly once to Snacky Finance; XY reconciliation is a separate step.</p>
                  {row.storage_seal_condition === "mismatch" ? <p className="mt-2 text-sm text-amber-900">An unnumbered digital bag ID is not a printed seal and does not, by itself, establish a shortage or damaged seal. Compare both photos and the machine.</p> : null}
                  {isUnnumberedEnrolledBag ? (
                    <div className="mt-4 space-y-3">
                      <p className="text-sm text-slate-700">This bag uses the protected Cash Handling receipt-and-count flow. The regular count field cannot post it until you confirm that you physically received the matching bag.</p>
                      <Link href={receiveHref} className="btn-primary inline-flex">Confirm receipt and count this bag</Link>
                    </div>
                  ) : (
                    <CashCountForm action={confirmCashCollectionCount} id={row.id}
                      clientSubmissionId={crypto.randomUUID()} />
                  )}
                </div>

              ) : awaitingPhysicalCount && row.custody_status === "removed" ? (
                <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
                  <strong>Storage receipt not recorded.</strong> If you already have this exact bag, record its actual receipt first; then save its cash count on the same removal. No new removal is created.
                  <Link className="mt-3 block font-semibold underline" href={`${detailHref(row.id)}#cash-storage-receipt`}>Record storage receipt →</Link>
                </div>

              ) : <p className="mt-4 text-sm text-slate-600">{tr("Open the original record to review its status. No count action is available here.", "افتح السجل الأصلي لمراجعة حالته. لا يوجد إجراء عد هنا.")}</p>}
              <Link href={detailHref(row.id)} className="mt-4 inline-block text-sm font-semibold text-emerald-800 underline">{tr("Open removal history and photos", "فتح سجل السحب والصور")}</Link>
            </section>
          );

        })}
      </div>
      {view !== "waiting" ? <PaginationControls basePath="/cash-collections/count" searchParams={{ month: selected, view }} page={page} pageSize={pageSize} totalCount={count ?? 0} itemLabel={tr("collections", "سحوبات")} /> : null}
    </div>
  );
}
