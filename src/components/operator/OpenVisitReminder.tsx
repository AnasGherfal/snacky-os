"use client";

import { useEffect, useState } from "react";
import { openMinutes, VISIT_REVIEW_MINUTES } from "@/lib/visit-reminders";

export function OpenVisitReminder({status, arrival, ar, ready}: {
  status:string; arrival?:string|null; ar:boolean; ready:boolean;
}) {
  const [now,setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!arrival) return;
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 60000);
    document.addEventListener("visibilitychange",tick);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",tick);
    };
  },[arrival]);
  const minutes = now === null ? null : openMinutes(status,arrival,now);
  if (minutes === null || minutes < VISIT_REVIEW_MINUTES.operator) return null;
  return <p role="status" className="text-xs font-semibold text-amber-900">
    {ar ? `الزيارة مفتوحة منذ ${minutes} دقيقة. ` : `Visit open for ${minutes} min. `}
    {ready ? (ar ? "أكّد إنهاء الزيارة قبل المغادرة." : "Complete the stop before leaving.")
      : (ar ? "راجع الخطوات المتبقية قبل المغادرة." : "Check the remaining steps before leaving.")}
  </p>;
}
