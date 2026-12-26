"use client";

import { useState } from "react";
import { findMachineLanes, type LaneResult } from "@/lib/machine-lane-search";
import { selectionDisplayCode } from "@/lib/xy-machine-layout-groups";

type View = "search" | "edits" | "pending";

export function MachineLaneFinder({ ar, lanes, edits, pending, errors, onOpen }: {
  ar: boolean;
  lanes: LaneResult[];
  edits: ReadonlySet<string>;
  pending: string[];
  errors: string[];
  onOpen: (code: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("search");
  const tr = (en: string, arabic: string) => ar ? arabic : en;
  const groups = [
    {id:"edits", codes:[...edits], label:tr("Unsaved", "غير محفوظة")},
    {id:"pending", codes:pending, label:tr("XY pending", "بانتظار XY")},
  ] as const;
  const group = groups.find(g => g.id === view);
  const showResults = Boolean(group || query.trim());
  const results = group ? lanes.filter(lane => group.codes.includes(lane.code)) : findMachineLanes(lanes, query);
  const missing = group?.codes.filter(code => !results.some(lane => lane.code === code)) ?? [];
  const reset = () => { setView("search"); setQuery(""); };
  return (
    <div className="mt-3 space-y-2" dir={ar ? "rtl" : "ltr"}>
      <label className="block text-sm font-semibold text-slate-800">
        {tr("Find a lane", "ابحث عن خانة")}
        <input type="search" dir="auto" className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base font-normal"
          placeholder={tr("Lane 011, product or barcode", "رقم الخانة 011 أو الصنف أو الباركود")}
          value={query} onChange={event => { setView("search"); setQuery(event.target.value); }} />
      </label>
      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        {groups.map(g => <button key={g.id} type="button" aria-pressed={view === g.id}
          disabled={!g.codes.length && view !== g.id}
          className="min-h-11 rounded-xl border border-slate-300 px-3 text-slate-800 disabled:border-transparent disabled:bg-slate-50 disabled:text-slate-500 aria-pressed:border-emerald-800 aria-pressed:bg-emerald-800 aria-pressed:text-white"
          onClick={() => { setQuery(""); setView(view === g.id ? "search" : g.id); }}>
          {g.label} · {g.codes.length}
        </button>)}
        {showResults && <button type="button" onClick={reset} className="min-h-11 px-2 text-emerald-800 underline">{tr("Clear", "مسح")}</button>}
      </div>
      {showResults && <div className="rounded-xl border border-slate-200 bg-slate-50 p-2">
        <p role="status" className="px-1 py-1 text-xs text-slate-700">
          {results.length ? tr(`Open a lane (${results.length})`, `افتح خانة (${results.length})`)
            : group ? tr("No matching lanes in this layout.", "لا توجد خانات مطابقة في المخطط الحالي.")
            : tr("No matching lane. Check the number or product.", "لا توجد خانة مطابقة. راجع الرقم أو الصنف.")}
        </p>
        {missing.length > 0 && <p className="px-1 text-sm text-amber-900">
          {tr("Check the XY layout for", "راجع مخطط XY للخانات")} <bdi dir="ltr">{missing.map(selectionDisplayCode).join(", ")}</bdi>
        </p>}
        <div className="max-h-64 space-y-1 overflow-y-auto">
          {results.map(lane => <button key={lane.code} type="button" onClick={() => onOpen(lane.code)}
            className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-slate-200 bg-white p-2 text-start text-sm">
            <span className="shrink-0 text-center"><bdi dir="ltr" className="block rounded bg-slate-900 px-2 py-1 font-mono font-bold text-white">{lane.label}</bdi>
              <span className="text-xs text-slate-600">{tr("Row", "الصف")} {lane.row}</span></span>
            <span className="min-w-0 flex-1 break-words">
              <bdi className="block font-semibold">{lane.current}</bdi>
              {lane.replacement && <span className="block text-xs">{tr("Change to", "تغيير إلى")} <bdi>{lane.replacement}</bdi></span>}
              {errors.includes(lane.code) && <span className="block text-xs text-rose-800">{tr("Review needed", "تحتاج مراجعة")}</span>}
              {edits.has(lane.code) && <span className="block text-xs text-amber-900">{groups[0].label}</span>}
              {pending.includes(lane.code) && <span className="block text-xs text-amber-900">{groups[1].label}</span>}
            </span>
            <span aria-hidden="true" className="text-emerald-800">{ar ? "←" : "→"}</span>
          </button>)}
        </div>
      </div>}
    </div>
  );
}
