import Link from "next/link";

export type DashboardPriorityAction = {
  key: string;
  title: string;
  detail: string;
  href: string;
  cta: string;
};

/** A compact first-screen action focus; the complete queue stays below. */
export function DashboardPriorityFocus({
  actions,
  remainingCount,
  partialSources,
  locale,
}: {
  actions: DashboardPriorityAction[];
  remainingCount: number;
  partialSources: boolean;
  locale: "en" | "ar";
}) {
  const ar = locale === "ar";
  const tr = (en: string, arabic: string) => ar ? arabic : en;

  return (
    <section aria-labelledby="dashboard-priority-title" className="mb-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 id="dashboard-priority-title" className="text-base font-bold text-slate-950 sm:text-lg">
            {tr("Start with these priorities", "ابدأ بهذه الأولويات")}
          </h2>
        </div>
        <span className="rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 tabular-nums">
          {tr(`${actions.length} first`, `أول ${actions.length} مهام`)}
        </span>
      </div>
      {actions.length > 0 ? (
        <div className="grid divide-y divide-slate-100 lg:grid-cols-3 lg:divide-x lg:divide-y-0 rtl:divide-x-reverse">
          {actions.map((item, index) => (
            <Link key={item.key} href={item.href}
              className="group flex min-w-0 flex-col p-3 text-start transition-colors hover:bg-emerald-50 sm:p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2">
              <div className="mb-1 inline-flex items-center gap-2 text-xs font-medium text-amber-900">
                <span aria-hidden="true" className="size-2 rounded-full bg-amber-500" />
                {tr(`Priority ${index + 1}`, `الأولوية ${index + 1}`)}
              </div>
              <h3 className="text-base font-bold leading-6 text-slate-950">{item.title}</h3>
              <p className="mt-1 flex-1 text-sm leading-5 text-slate-600">{item.detail}</p>
              <span className="mt-2 text-sm font-semibold text-emerald-800 group-hover:text-emerald-950">{item.cta}</span>
            </Link>
          ))}
        </div>
      ) : (
        <div role="status" className="px-5 py-6">
          <p className="font-semibold text-slate-900">
            {partialSources ? tr("Priority data is incomplete", "بيانات الأولويات غير مكتملة") : tr("No urgent actions found", "لا توجد مهام عاجلة")}
          </p>
          <p className="mt-1 text-sm leading-6 text-slate-600">
            {partialSources
              ? tr("Some sources could not be verified. An empty queue is not an all-clear.", "تعذر التحقق من بعض البيانات، والقائمة الفارغة لا تعني خلو التشغيل من المشاكل.")
              : tr("Current operating queues are clear. Continue checking machines and stock as usual.", "قوائم التشغيل الحالية خالية من المهام العاجلة؛ واصل متابعة الأجهزة والمخزون.")}
          </p>
        </div>
      )}
      {remainingCount > 0 ? (
        <div className="border-t border-slate-100 px-5 py-3 text-sm">
          <a href="#dashboard-more-actions" className="font-semibold text-emerald-800 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700">
            {tr(`See ${remainingCount} more actions`, `عرض ${remainingCount} مهام إضافية`)}
          </a>
        </div>
      ) : null}
      {partialSources ? (
        <div role="status" className="border-t border-amber-100 bg-amber-50 px-5 py-3 text-xs text-amber-950">
          {tr("Some data sources did not load; priorities reflect available records only.", "تعذر تحميل بعض البيانات؛ الأولويات معروضة حسب السجلات المتاحة فقط.")}
        </div>
      ) : null}
    </section>
  );
}
