import type {
  OperationResult,
  OperationSection,
  OperationState,
} from "./owner-operations";
import type { DueRouteCloseout } from "./owner-daily-closeout";
export type CloseData = {
  day: string;
  cash: {
    outstanding: number;
    carried: number;
    pending: number;
    variances: number;
    uncertain: number;
    counted_week: number;
  };
  purchases: {
    missing_receipts: number;
    due: number;
    balance: number | null;
    unknown_balances: number;
  };
  stops: {
    done: number;
    skipped: number;
    timed: number;
    median_minutes: number | null;
    terminal_open: number;
    remaining: number;
  };
  tasks: { done: number; open: number; overdue: number };
  sync: { pending: number; conflicts: number };
  inventory: { recent: number; outstanding: number };
  report: string | null;
  liquidityInstalled: boolean;
  salesRun: string | null;
  machines: {
    id: string;
    name: string;
    linked: boolean;
    calendar: boolean;
    fresh: boolean;
    mapped: boolean;
    lanes: number;
    invalid: number;
    configured: number;
  }[];
};
export function closingItems(
  snapshot: CloseData,
  routes: DueRouteCloseout | null,
  sections: OperationResult[],
  salesEnabled: boolean,
) {
  const count = (section: OperationSection, keys: OperationState[]) => {
    const x = sections.find((s) => s.section === section);
    if (x?.status !== "ready") return null;
    return keys.reduce((n, k) => n + (x.data.counts[k] ?? 0), 0);
  };
  const { cash, purchases, stops, tasks, sync, inventory } = snapshot;
  const due = routes?.asOfDate === snapshot.day ? routes : null;
  const checks = [
    [
      "decision",
      stops.terminal_open,
      "Closed route with unfinished stops",
      "جولة مغلقة بمحطات غير مكتملة",
      "/routes",
    ],
    [
      "decision",
      due?.routesNeedingWorkflowReview,
      "Route setup or missing operator",
      "إعداد جولة أو مشغّل غير معيّن",
      "/operations-health",
    ],
    [
      "decision",
      cash.variances,
      "Cash variance reviews",
      "مراجعات فروق النقد",
      "/cash-collections/action-queue",
    ],
    [
      "decision",
      count("stocktakes", ["stock_review"]),
      "Stocktake approvals",
      "اعتماد الجرد",
      "/inventory/stocktake",
    ],
    [
      "decision",
      purchases.unknown_balances,
      "Supplier balance needs verification",
      "رصيد مورّد يحتاج التحقق",
      "/purchases",
    ],
    [
      "decision",
      snapshot.liquidityInstalled ? 0 : 1,
      "Liquidity database setup missing",
      "إعداد قاعدة بيانات السيولة ناقص",
      "/finance/liquidity",
    ],
    [
      "staff",
      due?.routesWithUnfinishedStops,
      "Operator · finish due stops",
      "المشغّل · إتمام المحطات المستحقة",
      "/operations-health",
    ],
    [
      "staff",
      due?.routesNeedingBagCountReview,
      "Operator · verify returns",
      "المشغّل · تحقق من المرتجعات",
      "/operations-health",
    ],
    [
      "staff",
      cash.outstanding,
      "Cash team · confirm handover and count",
      "فريق النقد · التسليم والعد",
      "/cash-handling",
    ],
    [
      "staff",
      cash.pending,
      "Finance · reconcile counted cash",
      "المالية · مطابقة المبالغ المعدودة",
      "/cash-collections/action-queue",
    ],
    [
      "staff",
      inventory.outstanding,
      "Warehouse · investigate inventory differences",
      "المخزن · مراجعة فروقات المخزون",
      "/routes/inventory-review",
    ],
    [
      "staff",
      count("stocktakes", ["stock_count", "stock_recount"]),
      "Warehouse · count or recount",
      "المخزن · جرد أو إعادة عد",
      "/inventory/stocktake",
    ],
    [
      "staff",
      purchases.missing_receipts,
      "Buyer · check recent missing receipt files",
      "المشتري · راجع ملفات الفواتير الناقصة",
      "/purchases",
    ],
    [
      "staff",
      count("buying", ["buying_open", "buying_exception", "storage_pending"]),
      "Buyer · shopping and receipt follow-up",
      "المشتري · الشراء وتأكيد الاستلام",
      "/buying-lists",
    ],
    [
      "external",
      purchases.due,
      "Confirm due supplier deliveries",
      "تأكيد توريدات مستحقة",
      "/purchases",
    ],
    [
      "staff",
      count("issues", [
        "crm_unassigned",
        "crm_verify",
        "crm_blocked",
        "crm_overdue",
        "crm_acceptance",
        "crm_open",
      ]),
      "CRM · follow up and verify complaints",
      "خدمة العملاء · المتابعة والتحقق من الشكاوى",
      "/issues",
    ],
    [
      "staff",
      tasks.overdue,
      "Field team · overdue acknowledgment",
      "الفريق الميداني · تأخر قبول المهام",
      "/issues",
    ],
    [
      "staff",
      sync.conflicts,
      "Operations · review XY conflicts",
      "العمليات · راجع تعارضات المنصة",
      "/issues",
    ],
    [
      "external",
      sync.pending,
      "Awaiting XY verification",
      "بانتظار التحقق من المنصة",
      "/issues",
    ],
    [
      "external",
      salesEnabled && snapshot.salesRun ? 0 : 1,
      "Live sales evidence unavailable",
      "لا يوجد دليل مبيعات مباشر",
      "/reports/sales-coverage",
    ],
  ] as const;
  return checks.map(([kind, n, en, ar, href]) => ({
    kind:
      n == null || !Number.isSafeInteger(n) || n < 0
        ? "unknown"
        : n === 0
          ? "clear"
          : kind,
    n,
    en,
    ar,
    href,
  }));
}
export function capitalStress(input: {
  afterDebt: number;
  investor: number;
  minimum: number;
  restock: number;
  machine: number;
  months: number[];
}) {
  const { afterDebt, investor, minimum, restock, machine, months } = input;
  if (
    !Number.isFinite(afterDebt) ||
    ![investor, minimum, restock, machine].every(
      (v) => Number.isFinite(v) && v >= 0,
    ) ||
    machine <= 0
  )
    return null;
  const round = (v: number) => Math.round(v * 100) / 100;
  const headroom = round(afterDebt - investor - minimum - restock);
  const after = round(headroom - machine);
  // Only downside absorbs liquidity. No future operating profit is counted as cash.
  const scenarios =
    months.length >= 3 && months.every(Number.isFinite)
      ? [
          Math.min(...months),
          months.reduce((a, b) => a + b, 0) / months.length,
          Math.max(...months),
        ].map((profit) => ({
          profit: round(profit),
          buffer: round(after + Math.min(0, profit)),
        }))
      : [];
  return { headroom, after, scenarios };
}
