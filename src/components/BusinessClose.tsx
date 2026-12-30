import Link from "next/link";
import { getAuthenticatedSupabaseServerClient } from "@/lib/auth";
import { getServerI18n } from "@/lib/i18n/server";
import { readOwnerDueRouteCloseout } from "@/lib/owner-closeout-source";
import { getXyLiveSalesConfig } from "@/lib/xy-live-sales-sync";
import { closingItems, type CloseData } from "@/lib/business-review";
import type { OperationResult } from "@/lib/owner-operations";

export async function BusinessClose({
  sections,
}: {
  sections: OperationResult[];
}) {
  if (process.env.SNACKY_BUSINESS_REVIEW !== "1") return null;
  const ar = (await getServerI18n()).locale === "ar";
  const t = (en: string, arabic: string) => (ar ? arabic : en);
  const db = await getAuthenticatedSupabaseServerClient();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Tripoli",
  }).format(new Date());
  if (!db) return null;
  const [result, route] = await Promise.all([
    db.rpc("snacky_business_close_v1"),
    readOwnerDueRouteCloseout(db, today),
  ]);
  if (result.error || !result.data || result.data.day !== today)
    return (
      <p role="alert">
        {t(
          "Daily checks unavailable. Review the queues below.",
          "تعذر التحقق اليومي. راجع القوائم أدناه.",
        )}
      </p>
    );
  const data = result.data as CloseData;
  const { cash, stops, tasks, purchases, inventory } = data;
  const sales = getXyLiveSalesConfig();
  const items = closingItems(data, route.data, sections, sales.ready);
  const groups = {
    unknown: t("Could not verify", "تعذر التحقق"),
    decision: t("Management review", "مراجعة الإدارة"),
    staff: t("Employee follow-up", "متابعة الموظفين"),
    external: t("External confirmation", "تأكيد خارجي"),
    clear: t("No outstanding flags", "لا توجد تنبيهات معلقة"),
  };
  const names = data.machines.filter(
    (m) =>
      !m.fresh ||
      !m.calendar ||
      !m.mapped ||
      !m.linked ||
      m.invalid ||
      !m.lanes ||
      m.lanes !== m.configured,
  );
  return (
    <section dir={ar ? "rtl" : "ltr"} className="surface-card mb-5 space-y-3">
      <h2 className="text-xl font-semibold">
        {t("Daily close", "إقفال اليوم")} · {data.day}
      </h2>
      <p className="text-sm">
        {t(
          "Includes earlier open items. Counts can overlap. Pending sync is not an employee fault.",
          "يشمل الحالات السابقة المفتوحة. قد تتداخل الأعداد. انتظار المزامنة ليس خطأ الموظف.",
        )}
      </p>
      {Object.entries(groups).map(([key, title]) => {
        const rows = items.filter((r) => r.kind === key);
        return rows.length ? (
          <details
            key={key}
            open={key === "decision" || key === "unknown"}
            className="border-t pt-3"
          >
            <summary className="min-h-11 cursor-pointer font-semibold">
              {title} · {rows.length}
            </summary>
            {rows.map((r) => (
              <Link
                className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm underline"
                key={r.en}
                href={r.href}
              >
                <span>{t(r.en, r.ar)}</span>
                <strong>{r.n ?? "—"}</strong>
              </Link>
            ))}
          </details>
        ) : null;
      })}
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">
          {t("Cash and supplier evidence", "أدلة النقد والمورّدين")}
        </summary>
        <p>
          {cash.carried}{" "}
          {t("uncounted from earlier days", "حركات سابقة لم تُعدّ")} ·{" "}
          {cash.uncertain}{" "}
          {t(
            "open comparisons with incomplete or inconsistent time intervals. No shortage inferred.",
            "مقارنات مفتوحة بتوقيت ناقص أو متناقض. لا يُستنتج عجز.",
          )}
        </p>
        <p>
          {t(
            "Known unpaid supplier balances",
            "أرصدة المورّدين غير المسددة المعروفة",
          )}{" "}
          · {purchases.balance ?? 0} LYD
        </p>
      </details>
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">
          {t("Commissioning checks", "مراجعة التجهيز")} · {names.length}
        </summary>
        {names.map((m) => (
          <Link
            key={m.id}
            href={"/machines/" + m.id}
            className="block min-h-11 border-t py-2 text-sm"
          >
            <strong>{m.name}</strong> ·{" "}
            {[
              !m.linked && t("Link location", "اربط الموقع"),
              !m.mapped && t("Map XY", "ربط المنصة"),
              !m.calendar && t("Set hours", "الدوام"),
              !m.fresh && t("Verify stock", "راجع المخزون"),
              !!m.invalid &&
                t("Check capacities and mapping", "راجع السعة والربط"),
              (!m.lanes || m.lanes !== m.configured) &&
                t(
                  "Compare XY and configured lanes",
                  "قارن خانات المنصة والإعداد",
                ) +
                  " " +
                  m.lanes +
                  " / " +
                  m.configured,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Link>
        ))}
        <p>
          {t(
            "Confirm physical fit, cash float, connectivity, test vend, contact, warranty and assigned staff before activation. Counts alone do not establish readiness.",
            "تحقق من السعة والفكة والاتصال والبيع التجريبي وجهة الاتصال والضمان والموظفين قبل التشغيل.",
          )}
        </p>
      </details>
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">
          {t("Last seven Tripoli days", "آخر سبعة أيام بتوقيت طرابلس")}
        </summary>
        <div className="space-y-2 text-sm">
          <p>
            {stops.done} {t("completed stops", "محطات مكتملة")} ·{" "}
            {stops.skipped} {t("skipped", "متجاوزة")} · {tasks.done}{" "}
            {t("completed field tasks", "مهام ميدانية مكتملة")}
          </p>
          <p>
            {t(
              "Median recorded stop interval in minutes",
              "وسيط مدة المحطة المسجلة بالدقائق",
            )}{" "}
            {stops.median_minutes ?? "—"} ({stops.timed}/{stops.done}) ·{" "}
            {t(
              "This excludes travel and cannot establish payroll hours.",
              "لا يشمل التنقل ولا يحدد ساعات الأجر.",
            )}
          </p>
          <p>
            {cash.counted_week} {t("cash counts", "عمليات عد")} ·{" "}
            {inventory.recent}{" "}
            {t(
              "recent inventory differences still open",
              "فروقات مخزون حديثة ما زالت مفتوحة",
            )}
          </p>
          <p>
            {t("Monthly sales report through", "التقرير الشهري حتى")}{" "}
            {data.report ?? "—"} ·{" "}
            {sales.ready
              ? t("Last completed live run", "آخر مزامنة مبيعات")
              : t(
                  "Live sales not configured",
                  "المبيعات المباشرة غير مهيأة",
                )}{" "}
            {data.salesRun ?? "—"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link className="btn-secondary" href="/finance/growth-decisions">
              {t("Check expansion capital", "رأس مال التوسع")}
            </Link>
            <Link className="btn-secondary" href="/locations-pipeline">
              {t("Site pipeline", "المواقع المحتملة")}
            </Link>
          </div>
        </div>
      </details>
    </section>
  );
}
