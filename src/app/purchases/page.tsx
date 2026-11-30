import Link from "next/link";
import { PaginationControls } from "@/components/PaginationControls";
import { PurchaseTablePayment } from "@/components/PurchaseTablePayment";
import { DataTable, EmptyState, ErrorState, MobileCardList, MobileField, MobileRecordCard, PageHeader, PrimaryButton, SecondaryButton, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, requireCurrentProfileForPath } from "@/lib/auth";
import { canManagePurchases, canRecordPurchasePayments } from "@/lib/authz";
import { lyd } from "@/lib/format";
import { cleanSearchParams, getPagination, supabaseLikePattern, SearchParamsRecord } from "@/lib/pagination";
import { privateStorageObjectUrl, RECEIPT_IMAGE_BUCKET } from "@/lib/storage-buckets";
import { supplierPaymentState, supplierPaymentDate } from "@/lib/supplier-payment-state";
import { getServerI18n } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

type PaymentSummary = {
  purchase_order_id: string;
  total_amount_lyd: number | string;
  paid_amount_lyd: number | string;
  remaining_amount_lyd: number | string;
  payment_status: string;
  last_paid_at: string | null;
  payment_count: number;
};

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SearchParamsRecord & { error?: string; module?: string }> }) {
  const { locale } = await getServerI18n();
  const tr = (en: string, ar: string) => locale === "ar" ? ar : en;
  const params = cleanSearchParams(await searchParams);
  const { page, pageSize, from, to } = getPagination(params);
  const error = String(params.error ?? "");
  const sourceModule = String(params.module ?? "");
  const moduleQuery = sourceModule === "finance" ? "?module=finance" : "";
  const receiptFilter = typeof params.receipt === "string" ? params.receipt.trim().slice(0, 100) : "";
  const rawStart = typeof params.dateStart === "string" ? params.dateStart : "";
  const rawEnd = typeof params.dateEnd === "string" ? params.dateEnd : "";
  const dateStart = supplierPaymentDate(rawStart) ? rawStart : "";
  const dateEnd = supplierPaymentDate(rawEnd) ? rawEnd : "";
  const invalidDates = Boolean((rawStart && !dateStart) || (rawEnd && !dateEnd) || (dateStart && dateEnd && dateStart > dateEnd));
  const orderStatus = typeof params.orderStatus === "string" && ["draft", "received", "voided"].includes(params.orderStatus) ? params.orderStatus : "";
  const hasFilters = Boolean(receiptFilter || rawStart || rawEnd || orderStatus);
  const labels: Record<string, string> = {
    draft: tr("Draft", "مسودة"), received: tr("Received", "تم الاستلام"), voided: tr("Voided", "ملغاة"),
    unpaid: tr("Unpaid", "غير مدفوعة"), partially_paid: tr("Partially paid", "مدفوعة جزئياً"),
    paid: tr("Paid", "مدفوعة"), unknown: tr("Unknown", "غير مؤكد"),
  };
  const statusLabel = (status: string) => labels[status] ?? status;
  const money = (value: number) => locale === "ar" ? `${value.toLocaleString("en-GB", {minimumFractionDigits: 2, maximumFractionDigits: 2})} د.ل` : lyd(value);
  const profile = await requireCurrentProfileForPath("/purchases");
  const canCreatePurchase = canManagePurchases(profile);
  const canRecordPayment = canRecordPurchasePayments(profile);
  const supabase = await getAuthenticatedSupabaseServerClient();

  if (!supabase) {
    return <ErrorState title={tr("Purchases unavailable", "المشتريات غير متاحة")} body={tr("Snacky OS could not connect to the database.", "تعذر اتصال سناكي بقاعدة البيانات.")} />;
  }

  let purchaseQuery = supabase
    .from("purchase_orders")
    .select("id, order_date, receipt_number, receipt_url, receipt_storage_path, total_amount, manual_total_lyd, calculated_total_lyd, total_source, payment_method, payment_account_id, status, created_at, supplier:suppliers(name), created_by_member:team_members!purchase_orders_created_by_fkey(full_name)", { count: "exact" })
    .order("order_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (receiptFilter) purchaseQuery = purchaseQuery.ilike("receipt_number", supabaseLikePattern(receiptFilter));
  if (!invalidDates && dateStart) purchaseQuery = purchaseQuery.gte("order_date", dateStart);
  if (!invalidDates && dateEnd) purchaseQuery = purchaseQuery.lte("order_date", dateEnd);
  if (orderStatus) purchaseQuery = purchaseQuery.eq("status", orderStatus);
  // Filters are applied before pagination so older matching receipts are found.
  const { data: purchases, count, error: purchasesError } = invalidDates
    ? { data: [], count: 0, error: null }
    : await purchaseQuery.range(from, to);

  if (purchasesError) {
    console.error("[purchases] Failed to load purchases", purchasesError);
    return <ErrorState title={tr("Could not load purchases", "تعذر تحميل المشتريات")} body={tr("Supplier purchase records could not be loaded.", "تعذر تحميل سجلات مشتريات الموردين.")} action={<SecondaryButton href={`/purchases${moduleQuery}`}>{tr("Retry", "إعادة المحاولة")}</SecondaryButton>} />;
  }

  const purchaseIds = (purchases ?? []).map((purchase: any) => String(purchase.id));
  const summaryResult = purchaseIds.length
    ? await supabase
        .from("purchase_payment_summary")
        .select("purchase_order_id, total_amount_lyd, paid_amount_lyd, remaining_amount_lyd, payment_status, last_paid_at, payment_count")
        .in("purchase_order_id", purchaseIds)
    : { data: [] as PaymentSummary[], error: null };

  if (summaryResult.error) {
    console.error("[purchases] Failed to load derived supplier payment totals", summaryResult.error);
  }

  const paymentDataAvailable = !summaryResult.error;
  const paymentByPurchase = new Map<string, PaymentSummary>(
    ((summaryResult.data ?? []) as PaymentSummary[]).map((row) => [String(row.purchase_order_id), row]),
  );
  const paymentAction = (purchase: any) => {
    if (!canRecordPayment || purchase.status !== "received") return null;
    const summary = paymentDataAvailable ? paymentByPurchase.get(String(purchase.id)) : null;
    if (summary?.payment_status === "paid" || summary?.payment_status === "voided") return null;
    return <PurchaseTablePayment
      purchaseId={String(purchase.id)}
      userId={profile.id}
      supplier={purchase.supplier?.name ?? "Unknown supplier"}
      receipt={purchase.receipt_number ?? String(purchase.id).slice(0, 8)}
      paymentState={supplierPaymentState(purchase, summary)}
      defaultAccount={purchase.payment_account_id}
      defaultMethod={purchase.payment_method}
    />;
  };

  return (
    <div dir={locale === "ar" ? "rtl" : "ltr"} className="min-w-0">
      <PageHeader
        title={tr("Supplier Stock Purchases", "مشتريات الموردين")}
        subtitle={tr("Review receipts, stock and supplier balances. Use Mark paid to record a payment directly. Operator personal items are recorded separately in Operator Money.", "راجع الفواتير والمخزون وأرصدة الموردين وسجّل الدفعات مباشرة. مشتريات المشغّلين الشخصية مسجلة بشكل منفصل في حسابات المشغّلين.")}
        breadcrumbs={[
          { label: tr("Stock & Purchasing", "المخزون والمشتريات"), href: "/purchases" },
          { label: tr("Supplier purchases", "مشتريات الموردين") },
        ]}
        action={canCreatePurchase ? <PrimaryButton href={`/purchases/new${moduleQuery}`}>{tr("New purchase", "شراء جديد")}</PrimaryButton> : null}
      />
      <section className="surface-card mb-4 space-y-3" aria-label={tr("Purchase filters", "تصفية المشتريات")}>
        <form action="/purchases" method="get" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] xl:items-end">
          {sourceModule === "finance" ? <input type="hidden" name="module" value="finance" /> : null}
          <input type="hidden" name="pageSize" value={pageSize} />
          <label className="min-w-0"><span className="mb-1 block text-xs font-semibold text-slate-700">{tr("Receipt number", "رقم الفاتورة")}</span><input name="receipt" type="search" maxLength={100} defaultValue={receiptFilter} className="field-input" placeholder={tr("Find a receipt…", "ابحث عن فاتورة…")} /></label>
          <label className="min-w-0"><span className="mb-1 block text-xs font-semibold text-slate-700">{tr("From date", "من تاريخ")}</span><input name="dateStart" type="date" defaultValue={dateStart} className="field-input min-w-0" /></label>
          <label className="min-w-0"><span className="mb-1 block text-xs font-semibold text-slate-700">{tr("To date", "إلى تاريخ")}</span><input name="dateEnd" type="date" defaultValue={dateEnd} className="field-input min-w-0" /></label>
          <label className="min-w-0"><span className="mb-1 block text-xs font-semibold text-slate-700">{tr("Order status", "حالة الاستلام")}</span><select name="orderStatus" defaultValue={orderStatus} className="field-input"><option value="">{tr("All statuses", "جميع الحالات")}</option>{["draft", "received", "voided"].map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}</select></label>
          <div className="flex gap-2"><button type="submit" className="btn-primary flex-1">{tr("Filter", "تصفية")}</button>{hasFilters ? <Link href={`/purchases${moduleQuery}`} className="btn-secondary">{tr("Reset", "مسح")}</Link> : null}</div>
        </form>
        {invalidDates ? <p role="alert" className="text-sm font-semibold text-rose-700">{tr("Choose a valid date range. The start date must not be after the end date.", "اختر نطاقاً صحيحاً للتاريخ. يجب ألا يكون تاريخ البداية بعد النهاية.")}</p> : <p className="text-sm text-slate-600"><bdi className="font-semibold text-slate-950">{count ?? "—"}</bdi> {tr("matching purchases", "عملية شراء مطابقة")}</p>}
      </section>
      {error ? <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</div> : null}
      {!paymentDataAvailable ? (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm font-medium text-amber-900">
          {tr("Supplier payment totals are temporarily unavailable. Refresh before relying on balances.", "إجماليات دفعات الموردين غير متاحة مؤقتاً. حدّث الصفحة قبل الاعتماد على الأرصدة.")}
        </div>
      ) : null}
      {!purchases?.length ? (
        <EmptyState title={hasFilters ? tr("No matching purchases", "لا توجد مشتريات مطابقة") : tr("No supplier purchases yet", "لا توجد مشتريات موردين بعد")} body={hasFilters ? tr("Try another date or receipt number.", "جرّب تاريخاً أو رقم فاتورة آخر.") : tr("Create a purchase when products arrive for Snacky storage.", "سجّل عملية شراء عند وصول المنتجات إلى مخزن سناكي.")} />
      ) : (
        <>
          <MobileCardList>
            {purchases.map((purchase: any) => {
              const calculatedTotal = Number(purchase.calculated_total_lyd ?? purchase.total_amount ?? 0);
              const receiptTotal = purchase.manual_total_lyd === null || purchase.manual_total_lyd === undefined ? null : Number(purchase.manual_total_lyd);
              const displayTotal = receiptTotal ?? Number(purchase.total_amount ?? calculatedTotal);
              const difference = receiptTotal === null ? null : receiptTotal - calculatedTotal;
              const receiptUrl = String(purchase.receipt_url ?? "").trim() || privateStorageObjectUrl(RECEIPT_IMAGE_BUCKET, purchase.receipt_storage_path);
              const payment = paymentByPurchase.get(String(purchase.id));
              const paymentStatus = paymentDataAvailable && payment ? payment.payment_status : "unknown";

              return (
                <MobileRecordCard key={purchase.id}>
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="flex flex-wrap items-center gap-2 break-words text-base font-semibold text-slate-900">
                        <span>{purchase.supplier?.name ?? tr("Unknown supplier", "مورد غير معروف")}</span>
                        {receiptUrl ? <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">{tr("Receipt", "فاتورة")}</span> : null}
                      </h2>
                      <p className="mt-1 text-xs text-slate-500"><bdi>{purchase.order_date}</bdi> · {tr("Receipt", "فاتورة")} <bdi>{purchase.receipt_number ?? "-"}</bdi></p>
                    </div>
                    <StatusBadge status={purchase.status} label={statusLabel(purchase.status)} />
                  </div>
                  <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3">
                    <div><p className="text-xs text-slate-600">{tr("Receipt total", "إجمالي الفاتورة")}</p><bdi className="mt-1 block break-words text-lg font-bold tabular-nums text-slate-950">{money(displayTotal)}</bdi></div>
                    <div><p className="text-xs text-slate-600">{tr("Remaining to pay", "المبلغ المتبقي")}</p><bdi className="mt-1 block break-words text-lg font-bold tabular-nums text-slate-950">{paymentDataAvailable && payment ? money(Number(payment.remaining_amount_lyd)) : "—"}</bdi></div>
                    <MobileField label={tr("Paid", "المدفوع")}>{paymentDataAvailable && payment ? money(Number(payment.paid_amount_lyd)) : "—"}</MobileField>
                    <MobileField label={tr("Payment", "الدفع")}><StatusBadge status={paymentStatus} label={statusLabel(paymentStatus)} /></MobileField>
                  </div>
                  {difference !== null && Math.abs(difference) > 0.005 ? <p className="mt-2 text-sm font-medium text-amber-800">{tr("Receipt vs calculated difference", "الفرق بين الفاتورة والمحسوب")}: <bdi>{money(difference)}</bdi></p> : null}
                  <details className="workspace-disclosure mt-3">
                    <summary><span className="text-sm font-semibold">{tr("Invoice details", "تفاصيل الفاتورة")}</span></summary>
                    <div className="workspace-disclosure-body grid grid-cols-2 gap-3">
                      <MobileField label={tr("Calculated", "المحسوب")}>{money(calculatedTotal)}</MobileField>
                      <MobileField label={tr("Difference", "الفرق")}>{difference === null ? "—" : money(difference)}</MobileField>
                      <MobileField label={tr("Method", "الطريقة")}>{String(purchase.payment_method ?? "-").replaceAll("_", " ")}</MobileField>
                      <MobileField label={tr("Created by", "سجلها")}>{purchase.created_by_member?.full_name ?? "-"}</MobileField>
                    </div>
                  </details>
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    {paymentAction(purchase)}
                    <Link href={`/purchases/${purchase.id}${moduleQuery}`} className="btn-secondary w-full">{tr("View", "عرض")}</Link>
                    {receiptUrl ? <a href={receiptUrl} target="_blank" rel="noreferrer" className="btn-secondary w-full">{tr("View receipt", "عرض الفاتورة")}</a> : null}
                    {canCreatePurchase && purchase.status === "draft" ? <Link href={`/purchases/${purchase.id}/edit${moduleQuery}`} className="btn-secondary w-full">{tr("Edit", "تعديل")}</Link> : null}
                  </div>
                </MobileRecordCard>
              );
            })}
          </MobileCardList>

          <DataTable className="hidden md:block" headers={[tr("Date", "التاريخ"), tr("Supplier / receipt", "المورد / الفاتورة"), tr("Receipt total", "الإجمالي"), tr("Paid", "المدفوع"), tr("Remaining", "المتبقي"), tr("Payment", "الدفع"), tr("Order", "الاستلام"), tr("Actions", "الإجراءات")]}>
            {purchases.map((purchase: any) => {
              const calculatedTotal = Number(purchase.calculated_total_lyd ?? purchase.total_amount ?? 0);
              const receiptTotal = purchase.manual_total_lyd === null || purchase.manual_total_lyd === undefined ? null : Number(purchase.manual_total_lyd);
              const displayTotal = receiptTotal ?? Number(purchase.total_amount ?? calculatedTotal);
              const difference = receiptTotal === null ? null : receiptTotal - calculatedTotal;
              const receiptUrl = String(purchase.receipt_url ?? "").trim() || privateStorageObjectUrl(RECEIPT_IMAGE_BUCKET, purchase.receipt_storage_path);
              const payment = paymentByPurchase.get(String(purchase.id));
              const paymentStatus = paymentDataAvailable && payment ? payment.payment_status : "unknown";

              return (
                <tr key={purchase.id}>
                  <td><bdi>{purchase.order_date}</bdi></td>
                  <td><p className="font-semibold text-slate-950">{purchase.supplier?.name ?? "—"}</p><p className="mt-1 text-xs text-slate-500">{tr("Receipt", "فاتورة")} <bdi>{purchase.receipt_number ?? "—"}</bdi></p>{receiptUrl ? <a href={receiptUrl} target="_blank" rel="noreferrer" className="link-secondary">{tr("View receipt", "عرض الفاتورة")}</a> : null}</td>
                  <td><bdi className="font-semibold">{money(displayTotal)}</bdi>{difference !== null && Math.abs(difference) > 0.005 ? <p className="mt-1 text-xs text-amber-800">{tr("Difference", "الفرق")}: <bdi>{money(difference)}</bdi></p> : null}</td>
                  <td><bdi>{paymentDataAvailable && payment ? money(Number(payment.paid_amount_lyd)) : "—"}</bdi></td>
                  <td><bdi className="font-semibold">{paymentDataAvailable && payment ? money(Number(payment.remaining_amount_lyd)) : "—"}</bdi></td>
                  <td><StatusBadge status={paymentStatus} label={statusLabel(paymentStatus)} /></td>
                  <td><StatusBadge status={purchase.status} label={statusLabel(purchase.status)} /><p className="mt-1 text-xs text-slate-500">{purchase.created_by_member?.full_name ?? "—"}</p></td>
                  <td>
                    <div className="flex flex-wrap gap-2">
                      {paymentAction(purchase)}
                      <Link href={`/purchases/${purchase.id}${moduleQuery}`} className="btn-secondary">{tr("View", "عرض")}</Link>
                      {canCreatePurchase && purchase.status === "draft" ? <Link href={`/purchases/${purchase.id}/edit${moduleQuery}`} className="btn-secondary">{tr("Edit", "تعديل")}</Link> : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </DataTable>
          <PaginationControls basePath="/purchases" searchParams={params} page={page} pageSize={pageSize} totalCount={count ?? 0} itemLabel="purchases" />
        </>
      )}
    </div>
  );
}
