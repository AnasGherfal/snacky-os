import "server-only";
import Link from "next/link";
import { groupXyReview, type QueueRow } from "@/lib/xy-review";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { getCurrentProfile } from "@/lib/auth";
import { isOwnerAdminRole } from "@/lib/authz";

type Language = { ar: boolean };
type Names = Map<string, string>;

export function XyReview({ rows, names, ar, partial, dashboard = false }: Language & {
  rows: QueueRow[]; names: Names; partial: boolean; dashboard?: boolean;
}) {
  const groups = groupXyReview(rows);
  if (!groups.length && !partial) return null;
  return (
    <section id="xy-review" className="my-3 scroll-mt-20 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950" dir={ar ? "rtl" : "ltr"}>
      <h2 className="font-bold">{ar ? "متابعة مزامنة الماكينات" : "Machine updates awaiting XY"}</h2>
      {partial && <p role="status" className="mt-1 text-sm">{ar ? "القائمة غير مكتملة. تحقق من سجل المزامنة قبل الاعتماد على الأعداد." : "Partial results. Check sync history before relying on these counts."}</p>}
      <ul className="mt-2 divide-y divide-amber-200">
        {groups.map(group => {
          const message = group.conflict ? (ar ? "تحتاج مراجعة الإدارة" : "Management review needed")
            : group.offline ? (ar ? "آخر محاولة بدون اتصال" : "Offline at last attempt")
            : (ar ? "بانتظار التأكيد" : "Awaiting verification");
          const name = names.get(group.machine) || (ar ? "ماكينة" : "Machine") + " · " + group.machine.slice(0, 8);
          return <li key={group.route + group.machine} className="py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="break-words"><bdi>{name}</bdi> · {message}</strong>
              {dashboard && <Link prefetch={false} className="inline-flex min-h-11 items-center rounded-lg border border-amber-300 bg-white px-3 font-semibold" href={`/routes/${group.route}#xy-review`}>{ar ? "عرض الجولة" : "Open route"} · {group.route.slice(0,6)}</Link>}
            </div>
            <details>
              <summary className="cursor-pointer py-2">{ar ? "عرض الخانات" : "View lanes"} ({group.lanes.size})</summary>
              <p dir="ltr" className="break-words font-mono">{[...group.lanes].sort().join(" · ")}</p>
            </details>
          </li>;
        })}
      </ul>
      {!!groups.length && <p className="text-xs leading-5">{ar ? "إنهاء الزيارة لا يؤكد المزامنة. أبقِ الخانات المعطلة مغلقة حتى التحقق." : "Visit completion is separate from XY verification. Keep disabled lanes out of service until verified."}</p>}
    </section>
  );
}

// Render only inside the authorized route page, or the owner/admin dashboard.
// Optional reads stream separately so a queue outage cannot block a visit.
export async function PendingXyReview({ routeId, ar, names }: Language & { routeId?: string; names?: Names }) {
  if (!routeId && !isOwnerAdminRole(await getCurrentProfile())) return null;
  const fallback = <XyReview ar={ar} rows={[]} names={new Map()} partial />;
  let review: {rows: QueueRow[]; names: Names; partial: boolean};
  try {
    const db = getSupabaseAdminClient();
    if (!db) return fallback;
    const results = await Promise.all(["xy_pending_slot_changes", "xy_stop_quantity_syncs"].map(table => {
      const query = db.from(table).select("route_id,machine_id,slot_code,status,last_error")
        .in("status", ["pending","conflict"]).order("created_at", {ascending:false}).limit(250);
      return routeId ? query.eq("route_id",routeId) : query;
    }));
    const rows = results.flatMap(result => result.data ?? []);
    const partial = results.some(result => result.error || (result.data?.length ?? 0) >= 250);
    if (!rows.length) return partial ? fallback : null;
    const labels = names ?? new Map<string,string>();
    if (!names) {
      const machines = await db.from("machines").select("id,name").in("id", [...new Set(rows.map(row => row.machine_id))]);
      for (const machine of machines.data ?? []) labels.set(machine.id, machine.name);
    }
    review = {rows, names: labels, partial};
  } catch {
    return fallback;
  }
  return <XyReview ar={ar} {...review} dashboard={!routeId}/>;
}
