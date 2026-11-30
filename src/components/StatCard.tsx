export function StatCard({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return <div className="surface-card"><p className="text-xs font-medium leading-5 text-slate-600 sm:text-sm">{label}</p><p className="mt-1.5 break-words text-[1.5rem] font-bold tabular-nums tracking-tight text-slate-950 sm:text-2xl">{value}</p>{note ? <p className="mt-1 text-xs leading-5 text-slate-500">{note}</p> : null}</div>;
}
