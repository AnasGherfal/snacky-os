import Link from "next/link";
import {
  getAuthenticatedSupabaseServerClient,
  getCurrentProfile,
} from "@/lib/auth";
import { hasAnyRole } from "@/lib/authz";
import { buyingPlannerRoles } from "@/lib/buying-lists";
import { supplyReview, type SupplyReport } from "@/lib/supply-review";
import { SupplyChecklist } from "./SupplyChecklist";

export async function SupplyReview({ ar }: { ar: boolean }) {
  if (process.env.SNACKY_BUSINESS_REVIEW !== "1") return null;
  const profile = await getCurrentProfile();
  if (
    !profile ||
    profile.active_status !== "active" ||
    profile.must_change_password ||
    !hasAnyRole(profile, [...buyingPlannerRoles])
  )
    return null;
  const t = (en: string, arabic: string) => (ar ? arabic : en);
  const db = await getAuthenticatedSupabaseServerClient();
  const result = await db?.rpc("snacky_supply_review_v1");
  if (!result?.data || result.error)
    return (
      <p role="alert">
        {t(
          "Stock forecast unavailable. Existing assignments are below.",
          "تعذر حساب الاحتياج. المهام الحالية بالأسفل.",
        )}
      </p>
    );
  const report = result.data as SupplyReport;
  const { rows, shoppingDay, through, current } = supplyReview(report);
  const checks = rows.filter((r) => r.count),
    priced = rows.filter(
      (r) => (r.previous && r.cost && r.cost > r.previous) || r.marginRisk,
    );
  const draft = rows.flatMap((r) =>
    r.proposal ? [{ item: r.proposal, review: r.review }] : [],
  );
  const groups = new Map<string, typeof rows>();
  for (const r of rows.filter((r) => r.required > 0 && !r.incomplete)) {
    const key = r.supplier || t("Supplier unconfirmed", "المورّد غير مؤكد");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const missing = rows.filter((r) => r.incomplete);
  return (
    <section
      className="surface-card my-4 space-y-3 text-sm"
      dir={ar ? "rtl" : "ltr"}
    >
      <h2 className="text-lg font-bold">
        {t("Saturday buying review", "مراجعة مشتريات السبت")} · {shoppingDay}
      </h2>
      <p>
        {t("Forecast through", "التوقع حتى")} {through} ·{" "}
        {t("Monthly report through", "التقرير الشهري حتى")} {report.end ?? "—"}
      </p>
      <p>
        {t(
          "Demand uses selling days at each site. Stock already there offsets local demand only. Bag stock and reservations need review. Verify deliveries, expiry, funds and actual prices before ordering.",
          "الطلب حسب أيام العمل بكل موقع ويُخصم مخزونه محلياً. راجع العهدة والحجوزات والتوصيل والصلاحية والسيولة والأسعار قبل الطلب.",
        )}
      </p>
      {!current && (
        <p role="alert">
          {t(
            "Need a report covering at least seven days and ending within the past week.",
            "يلزم تقرير يغطي سبعة أيام على الأقل وينتهي خلال الأسبوع الأخير.",
          )}
        </p>
      )}
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">
          {t("Count first", "الجرد أولاً")} · {checks.length}
        </summary>
        {checks.map((r) => (
          <p key={r.id}>
            {r.name} ·{" "}
            {t("Open differences in 30 days", "فروقات مفتوحة خلال ٣٠ يوماً")}{" "}
            {r.cases} · {t("Ledger", "السجل")} {r.physical}
          </p>
        ))}
        <Link className="btn-secondary" href="/inventory/stocktake">
          {t("Open stocktake", "فتح الجرد")}
        </Link>
      </details>
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">
          {t(
            "Cost increases or nonpositive unit margin",
            "ارتفاع التكلفة أو هامش غير موجب",
          )}{" "}
          · {priced.length}
        </summary>
        {priced.map((r) => (
          <p key={r.id}>
            {r.name} · {t("Cost", "التكلفة")} {r.previous ?? "—"} →{" "}
            {r.cost ?? "—"} · {t("Unit margin", "هامش الوحدة")}{" "}
            {r.margin?.toFixed(2) ?? "—"} LYD
          </p>
        ))}
      </details>
      <details>
        <summary className="min-h-11 cursor-pointer">
          {t("Incomplete demand or stock", "طلب أو مخزون ناقص البيانات")} ·{" "}
          {missing.length} ·{" "}
          {t("Unmapped report groups", "مجموعات تقرير غير مرتبطة")}{" "}
          {report.unmapped}
        </summary>
        {missing.map((r) => (
          <p key={r.id}>
            {r.name} ·{" "}
            {t(
              "Verify stock, calendar and product history",
              "راجع المخزون والدوام وسجل الصنف",
            )}
          </p>
        ))}
      </details>
      {Array.from(groups, ([supplier, items]) => (
        <details key={supplier}>
          <summary className="min-h-11 cursor-pointer font-bold">
            {supplier} · {items.length} ·{" "}
            {items.filter((i) => i.emergency).length}{" "}
            {t("before Saturday", "قبل السبت")}
          </summary>
          {items.map((r) => (
            <article className="space-y-1 border-t py-3" key={r.id}>
              <strong>
                {r.name} · {r.required} {t("units needed", "وحدة مطلوبة")} ·{" "}
                {r.suggestedBoxesQty ?? "—"} × {r.caseQuantity ?? "—"}
              </strong>
              <p>
                {t(
                  "Storage / reserved / free / bag",
                  "المخزن / المحجوز / المتاح / العهدة",
                )}{" "}
                {r.physical} / {r.reserved} / {r.free} / {r.custody}
              </p>
              <p>
                {t(
                  "Installed / expected demand",
                  "داخل الماكينات / الطلب المتوقع",
                )}{" "}
                {r.installed} / {r.projected} ·{" "}
                {t("Estimated cost", "التكلفة المتوقعة")}{" "}
                {r.estimatedCost?.toFixed(2) ?? "—"} LYD
              </p>
              <p>
                {r.emergency
                  ? t("Review before Saturday", "راجع قبل السبت")
                  : t("Needed by", "مطلوب بحلول")}{" "}
                {r.arrival} · {t("Order by", "اطلب بحلول")}{" "}
                {r.orderBy ?? t("Confirm lead time", "تحقق من مدة التوريد")}
              </p>
              {r.pressure.length > 0 && (
                <p>
                  {t(
                    "Empty lanes with demand above capacity. Review compatible lanes at",
                    "خانات فارغة والطلب يتجاوز السعة. راجع الخانات المتوافقة في",
                  )}{" "}
                  {r.pressure.join(" · ")}
                </p>
              )}
              {r.review && (
                <p className="font-medium text-amber-800">
                  {t(
                    "Held for stock, allocation, packaging or margin review",
                    "معلّق لمراجعة الكمية أو الحجز أو حجم الصندوق أو الهامش",
                  )}
                </p>
              )}
            </article>
          ))}
        </details>
      ))}
      {draft.length > 0 ? (
        <SupplyChecklist
          key={JSON.stringify(draft)}
          ar={ar}
          userId={profile.id}
          rows={draft}
        />
      ) : (
        <p>
          {t(
            "No boxes ready for draft. Review exceptions above.",
            "لا صناديق جاهزة للمسودة. راجع الحالات أعلاه.",
          )}
        </p>
      )}
    </section>
  );
}
