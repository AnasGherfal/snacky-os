import { isActiveRouteStatus, isRouteStopActiveStatus, isRouteStopDoneStatus, ROUTE_STOP_PICKED_STATUS } from "./route-workflow.ts";

// Operational prompts only. Elapsed time is neither inactivity nor a payroll event.
export const VISIT_REVIEW_MINUTES = { operator: 30, admin: 60 } as const;

type Relation<T> = T | T[] | null;
export type VisitStop = {
  id: string;
  status?: string | null;
  stop_order?: number | null;
  arrived_at?: string | null;
  machine?: Relation<{ name?: string | null }>;
};
export type VisitRoute = {
  id: string;
  status?: string | null;
  operator_id?: string | null;
  operator?: Relation<{full_name?: string | null}>;
  route_date?: string | null;
  route_stops?: readonly VisitStop[] | null;
};

export function openMinutes(status: string | null | undefined, arrival: string | null | undefined, now: number) {
  if (status === ROUTE_STOP_PICKED_STATUS || !isRouteStopActiveStatus(status) || !arrival ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$/.test(arrival)) return null;
  const start = Date.parse(arrival);
  return Number.isFinite(start) && Number.isFinite(now) && start <= now ? Math.floor((now - start) / 60000) : null;
}

type Reminder = {
  routeId: string; date: string; operator?: string | null; overdue: boolean;
  kind: "visit" | "returns" | "overdue";
  stop?: VisitStop; minutes?: number;
};

// One row per route, oldest open visit first. A partial pickup still lands on
// the route so its usual pickup and visit eligibility checks remain in force.
export function visitReminders(routes: readonly VisitRoute[], role: keyof typeof VISIT_REVIEW_MINUTES,
  today: string, now: number): Reminder[] {
  const found = new Map<string, Reminder>();
  for (const route of routes) {
    const date = route.route_date;
    if (!route.id || !route.operator_id || found.has(route.id) || !date || date > today ||
        !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date) continue;
    const active = isActiveRouteStatus(route.status);
    if (!active && route.status !== "assigned") continue;
    const operator = Array.isArray(route.operator) ? route.operator[0] : route.operator;
    const base = {routeId:route.id, date, overdue:date < today, operator:operator?.full_name};
    const stops = route.route_stops ?? [];
    let oldest: Reminder | undefined;
    if (active) for (const stop of stops) {
      const minutes = openMinutes(stop.status, stop.arrived_at, now);
      if (!stop.id || minutes === null || minutes < VISIT_REVIEW_MINUTES[role]) continue;
      if (!oldest || minutes > (oldest.minutes ?? 0)) oldest = {...base, kind:"visit", stop, minutes};
    }
    if (oldest) found.set(route.id, oldest);
    else if (active && stops.length && stops.every(stop => stop.id && isRouteStopDoneStatus(stop.status))) {
      found.set(route.id, {...base, kind:"returns"});
    } else if (base.overdue) found.set(route.id, {...base, kind:"overdue"});
  }
  return [...found.values()].sort((a,b) => Number(b.overdue)-Number(a.overdue) ||
    (b.minutes ?? 0)-(a.minutes ?? 0) || a.date.localeCompare(b.date) || a.routeId.localeCompare(b.routeId));
}
