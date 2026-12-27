import Link from "next/link";
import { visitReminders, type VisitRoute } from "@/lib/visit-reminders";

export function VisitReminders({routes, admin = false, today, ar, now}: {
  routes: readonly VisitRoute[]; admin?: boolean; today: string; ar: boolean; now: number;
}) {
  const reminders = visitReminders(routes, admin ? "admin" : "operator", today, now);
  if (!reminders.length) return null;
  const tr = (en:string, arabic:string) => ar ? arabic : en;
  const cards = reminders.map(item => {
    const {stop, minutes, routeId} = item;
    const machine = Array.isArray(stop?.machine) ? stop.machine[0] : stop?.machine;
    const label = machine?.name || (stop?.stop_order != null ? tr("Stop ", "المحطة ") + stop.stop_order : tr("Visit","الزيارة"));
    const href = (admin ? "/routes/" : "/operator/routes/") + routeId + (stop ? "#visit-" + stop.id : "");
    return <Link key={routeId} href={href} prefetch={false}
      className="flex min-h-12 flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white p-3 text-sm text-slate-900">
      <span className="min-w-0 break-words">
        <span className="block text-xs text-slate-600">
          {item.operator && admin && <><bdi>{item.operator}</bdi> · </>}
          <bdi>{item.date}</bdi> · <bdi>#{routeId.slice(0,6)}</bdi>
          {item.overdue && <strong className="text-amber-900"> · {tr("Overdue","متأخرة")}</strong>}
        </span>
        <strong className="mt-1 block">
          {item.kind === "visit" ? <><bdi>{label}</bdi> · {tr(`Open for ${minutes} min`, `مفتوحة منذ ${minutes} دقيقة`)}</>
            : item.kind === "returns" ? tr("Stops finished. Review returns and route closure.", "انتهت المحطات. راجع المرتجعات وإغلاق الجولة.")
            : tr("Check the remaining route work", "راجع ما تبقى من الجولة")}
        </strong>
      </span>
      <span className="font-semibold text-emerald-800">{stop ? tr("Review stop","راجع المحطة") : tr("Open route","افتح الجولة")} {ar ? "←" : "→"}</span>
    </Link>;
  });
  return <section dir={ar ? "rtl" : "ltr"} className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-3">
    <h2 className="font-bold text-amber-950">{tr("Routes to review","جولات تحتاج مراجعة")} ({cards.length})</h2>
    {cards.slice(0,3)}
    {cards.length > 3 && <details><summary className="cursor-pointer py-3 text-sm font-semibold">{tr("More routes","باقي الجولات")} ({cards.length-3})</summary>
      <div className="space-y-2">{cards.slice(3)}</div>
    </details>}
  </section>;
}
