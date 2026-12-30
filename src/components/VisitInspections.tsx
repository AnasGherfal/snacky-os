"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
type Item = {
  id: string;
  issue: string;
  priority: string;
  notes: string;
  machine: string;
  name: string;
};
export function VisitInspections({
  route,
  ar,
  machine,
}: {
  route: string;
  ar: boolean;
  machine?: string;
}) {
  const [result, set] = useState<{ route: string; rows: Item[] | null }>();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(
          "/api/operator/routes/" + encodeURIComponent(route) + "/inspections",
          { cache: "no-store", signal: controller.signal },
        );
        if (!res.ok) throw Error();
        const rows = await res.json();
        if (!controller.signal.aborted) set({ route, rows });
      } catch {
        if (!controller.signal.aborted) set({ route, rows: null });
      }
    }
    void load();
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      window.removeEventListener("focus", load);
    };
  }, [route]);
  if (result?.route !== route) return null;
  if (!result.rows)
    return (
      <Link className="btn-secondary" href="/operator/issues">
        {ar
          ? "تعذر تحميل الفحوصات · راجع المهام"
          : "Inspections unavailable · check tasks"}
      </Link>
    );
  const rows = result.rows.filter((x) => !machine || x.machine === machine);
  if (!rows.length) return null;
  return (
    <aside
      className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-slate-950"
      dir={ar ? "rtl" : "ltr"}
    >
      <strong>
        {machine
          ? ar
            ? "فحص في هذه المحطة"
            : "Inspect at this stop"
          : ar
            ? "راجع الأدوات المطلوبة قبل الانطلاق"
            : "Check tools before leaving"}
      </strong>
      {rows.map((x) => (
        <div key={x.id} className="break-words">
          <p>
            {x.name} · {x.priority}
          </p>
          <p className="whitespace-pre-line">{x.notes}</p>
          {(machine
            ? [
                ar
                  ? "تحقق من الشاشة والاتصال"
                  : "Check display and connectivity",
                ar
                  ? "وثّق نتيجة الفحص في البلاغ"
                  : "Record test outcome in issue",
              ]
            : [ar ? "جهز الأدوات المذكورة" : "Pack listed equipment"]
          ).map((l) => (
            <label key={l} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" />
              {l}
            </label>
          ))}
          <Link
            className="btn-secondary min-h-11"
            href={"/issues/" + x.issue + "#field-work"}
          >
            {ar ? "فتح المهمة وإرفاق الدليل" : "Open task and add proof"}
          </Link>
        </div>
      ))}
    </aside>
  );
}
