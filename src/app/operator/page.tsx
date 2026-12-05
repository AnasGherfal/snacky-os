import { WorkspaceDisclosure } from "@/components/ui";
﻿import Link from "next/link";
import { EmptyState, ErrorState, PageHeader, PrimaryButton, SecondaryButton, SectionCard, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canExecuteRoutes, canManageOperations } from "@/lib/authz";
import { loadAccessibleOperatorIds } from "@/lib/operator-route-access";
import { type OperatorRoutePreviewRow } from "@/lib/operator-route-types";
import { prioritizeAssignedOperatorRoutes, routeQueueItem } from "@/lib/operator-route-list-focus";
import { getServerI18n } from "@/lib/i18n/server";
import { isOperatorVisibleRouteStatus, isTerminalRouteStatus, routeDisplayStatus } from "@/lib/route-workflow";

export const dynamic = "force-dynamic";

export default async function OperatorPage() {
  const { locale } = await getServerI18n();
  const tr = (en: string, ar: string) => locale === "ar" ? ar : en;
  const todayTripoli = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const supabase = await getAuthenticatedSupabaseServerClient();
  const profile = await getCurrentProfile();
  if (!supabase) {
    return (
      <>
        <ErrorState title="Operator routes unavailable" body="Supabase is not configured, so Snacky OS cannot load assigned routes." />
      </>
    );
  }

  if (!profile || !canExecuteRoutes(profile)) {
    return (
      <>
        <ErrorState title="Operator routes unavailable" body="Your account cannot execute routes." />
      </>
    );
  }

  // Incident records are private to the signed-in operator. Use their own
  // authenticated session and an explicit team-member filter as well as RLS.
  const incidentResult = profile.team_member_id
    ? await supabase.from("operator_incidents")
      .select("id,incident_date,description,severity,status,deduction_amount_lyd")
      .eq("operator_id", profile.team_member_id)
      .order("incident_date", { ascending: false })
      .order("created_at", { ascending: false })
    : null;
  const ownIncidents = incidentResult?.data ?? [];
  const incidentStatus = (status: string) => {
    switch (status) {
      case "pending": return tr("Pending review", "قيد المراجعة");
      case "approved": return tr("Approved", "معتمد");
      case "applied_to_payroll": return tr("Applied to payroll", "تم الخصم من المرتب");
      case "cancelled": return tr("Cancelled", "ملغى");
      default: return status;
    }
  };
  const incidentSeverity = (severity: string) => {
    switch (severity) {
      case "level_1_small": return tr("Minor", "بسيطة");
      case "level_2_medium": return tr("Medium", "متوسطة");
      case "level_3_serious": return tr("Serious", "جسيمة");
      case "level_4_critical": return tr("Critical", "حرجة");
      default: return severity;
    }
  };
  const canManageAllRoutes = canManageOperations(profile);
  const accessibleOperatorIds = await loadAccessibleOperatorIds(supabase, profile);
  const routeSelect = "id, route_date, status, operator_id, route_stops(id, status, stop_order, machine_id)";
  const [assignedResult, availableResult] = await Promise.all([
    canManageAllRoutes
      ? supabase
        .from("routes")
        .select(routeSelect)
        .not("operator_id", "is", null)
        .order("route_date", { ascending: false })
      : accessibleOperatorIds.length
        ? supabase
          .from("routes")
          .select(routeSelect)
          .in("operator_id", accessibleOperatorIds)
          .order("route_date", { ascending: false })
        : Promise.resolve({ data: [], error: null }),
    supabase
      .from("routes")
      .select(routeSelect)
      .is("operator_id", null)
      .order("route_date", { ascending: true }),
  ]);
  const routesError = assignedResult.error ?? availableResult.error;
  const assignedRoutes = (assignedResult.data ?? []) as OperatorRoutePreviewRow[];
  const activeAssignedRoutes = prioritizeAssignedOperatorRoutes(
    assignedRoutes.filter(route => !isTerminalRouteStatus(route.status)), todayTripoli, true,
  ).map(item => item.route);
  const featuredRoute = activeAssignedRoutes[0] ?? null;
  const featuredSummary = featuredRoute ? routeQueueItem(featuredRoute,todayTripoli,true) : null;
  const completedAssignedRoutes = assignedRoutes
    .filter((route) => isTerminalRouteStatus(route.status))
    .sort((a, b) => String(b.route_date ?? "").localeCompare(String(a.route_date ?? "")))
    .slice(0, 6);
  const availableRoutes = ((availableResult.data ?? []) as OperatorRoutePreviewRow[]).filter((route) => isOperatorVisibleRouteStatus(route.status));
  const routes = [...activeAssignedRoutes, ...availableRoutes]
    .filter((route, index, rows) => rows.findIndex((candidate) => candidate.id === route.id) === index)
    .filter((route) => !isTerminalRouteStatus(route.status));

  if (routesError) {
    console.error("[operator] Failed to load assigned routes", routesError);
    return (
      <>
        <ErrorState title="Could not load assigned routes" body="Snacky OS could not load the operator route list." action={<SecondaryButton href="/operator">Retry</SecondaryButton>} />
      </>
    );
  }

  return (
    <>
      <div className="space-y-6">
        <PageHeader
          title={tr("Today’s routes", "جولات اليوم")}
          subtitle={tr("Pick up stock, complete visits and return remaining products.", "استلم المخزون وأكمل الزيارات وأعد المنتجات المتبقية.")}
          action={<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end"><PrimaryButton href="/operator/routes">{tr("All my routes", "كل جولاتي")}</PrimaryButton><SecondaryButton href="/cash-handling/deposit">{tr("Deposit cash bags", "إيداع أكياس النقدية")}</SecondaryButton></div>}
        />

        {profile.team_member_id ? (
          <SectionCard>
            <div className="p-4" dir={locale === "ar" ? "rtl" : "ltr"}>
              <h2 className="text-base font-semibold text-slate-900">{tr("Performance & deductions", "الأداء والخصومات")}</h2>
              <p className="mt-1 text-sm text-slate-600">{tr("Your own recorded incidents. Pending entries are not approved deductions. Contact management to provide an explanation or request a correction.", "سجل المخالفات الخاص بك فقط. المخالفات قيد المراجعة ليست خصومات معتمدة. تواصل مع الإدارة لتقديم توضيح أو طلب تصحيح.")}</p>
              {incidentResult?.error ? (
                <p role="alert" className="mt-3 text-sm text-rose-700">{tr("Could not load your incident history. Refresh to try again.", "تعذر تحميل سجل المخالفات. حدّث الصفحة للمحاولة مرة أخرى.")}</p>
              ) : ownIncidents.length === 0 ? (
                <p className="mt-3 text-sm text-slate-600">{tr("No recorded incidents.", "لا توجد مخالفات مسجلة.")}</p>
              ) : (
                <div className="mt-3 space-y-3">
                  {ownIncidents.map((incident) => (
                    <article key={incident.id} className="rounded-xl border border-slate-200 bg-white p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p dir="ltr" className="text-sm font-semibold tabular-nums text-slate-700">{incident.incident_date}</p>
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${incident.status === "pending" ? "bg-amber-100 text-amber-950" : "bg-slate-100 text-slate-700"}`}>{incidentStatus(String(incident.status))}</span>
                      </div>
                      <p className="mt-2 break-words text-sm text-slate-900">{incident.description}</p>
                      <p className="mt-2 text-xs text-slate-600">{tr("Severity", "درجة المخالفة")}: {incidentSeverity(String(incident.severity))}</p>
                      <p className="mt-2 text-sm font-semibold text-slate-800">{incident.status === "cancelled" ? tr("No deduction", "لا يوجد خصم") : incident.status === "pending" && Number(incident.deduction_amount_lyd) === 0 ? tr("Deduction not decided", "لم تحدد قيمة الخصم") : `${incident.status === "pending" ? tr("Proposed deduction", "الخصم المقترح") : tr("Deduction", "الخصم")}: ${Number(incident.deduction_amount_lyd).toFixed(2)} LYD`}</p>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </SectionCard>
        ) : null}

        {featuredRoute && featuredSummary ? (
          <section aria-labelledby="operator-home-next-route-title"
            className="overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3 bg-emerald-950 p-4 text-white sm:p-5">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-amber-300">{tr(canManageAllRoutes ? "TEAM · NEXT ROUTE" : "YOUR NEXT ROUTE", canManageAllRoutes ? "الفريق · الجولة التالية" : "جولتك التالية")}</p>
                <h2 id="operator-home-next-route-title" className="mt-1 text-xl font-bold">
                  {featuredSummary.urgency === "in_progress"
                    ? tr("Resume active work", "تابع الجولة الجارية")
                    : featuredSummary.urgency === "overdue"
                      ? tr("Review overdue work", "راجع الجولة المتأخرة")
                      : tr("Open next scheduled route", "افتح الجولة المجدولة التالية")}
                </h2>
                <p dir="ltr" className="mt-1 inline-block tabular-nums text-sm text-emerald-100">{featuredRoute.route_date || "—"}</p>
                <p className="mt-2 text-sm text-emerald-100">
                  {featuredSummary.unfinishedStops === null
                    ? tr("Stop count unverified", "عدد المواقع غير مؤكد")
                    : tr(String(featuredSummary.unfinishedStops) + " unfinished stops", "متبقي " + featuredSummary.unfinishedStops + " مواقع")}
                </p>
              </div>
              <Link href={`/operator/routes/${featuredRoute.id}`}
                className="flex min-h-12 w-full shrink-0 items-center justify-center rounded-xl bg-amber-400 px-5 py-3 text-center text-sm font-bold text-slate-950 hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-100 sm:w-auto">
                {tr("Open route", "فتح الجولة")}
              </Link>
            </div>

          </section>
        ) : null}

        <SectionCard>
          <div className="p-4">
            <h2 className="text-base font-semibold text-slate-900">{tr("Route snapshot", "ملخص الجولات")}</h2>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold text-slate-500">{tr("Open assigned", "المسندة المفتوحة")}</div>
                <div className="mt-1 text-2xl font-semibold text-slate-900">{activeAssignedRoutes.length}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold text-slate-500">{tr("Available", "المتاحة")}</div>
                <div className="mt-1 text-2xl font-semibold text-slate-900">{availableRoutes.length}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold text-slate-500">{tr("Completed", "المكتملة")}</div>
                <div className="mt-1 text-2xl font-semibold text-slate-900">{completedAssignedRoutes.length}</div>
              </div>
            </div>
          </div>
        </SectionCard>

        {!routes?.length ? (
          <EmptyState title="No assigned routes" body="Assigned routes for today and upcoming dates will appear here." />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {routes.filter(route=>route.id!==featuredRoute?.id).map((route) => {
              const item = routeQueueItem(route, todayTripoli, true);
              return (
                <Link key={route.id} href={`/operator/routes/${route.id}`} className="block rounded-lg border border-slate-200 bg-white p-4 transition hover:shadow-md">
                  <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">{route.route_date}</div>
                      <div className="mt-1 text-sm text-slate-500">{item.doneStops === null
                            ? tr("Stop progress unavailable", "تقدم المواقع غير متاح")
                            : item.totalStops === 0
                              ? tr("No stops configured", "لا توجد مواقع مسجلة")
                              : tr(String(item.doneStops) + "/" + item.totalStops + " completed or skipped",
                                item.doneStops + "/" + item.totalStops + " مكتمل أو متخطى")}</div>
                    </div>
                    <div className="shrink-0">
                      <StatusBadge status={routeDisplayStatus(route.status, route.operator_id)} />
                    </div>
                  </div>
                  {item.progressPercent !== null ? (
                    <div role="progressbar" aria-valuenow={item.doneStops ?? 0}
                      aria-valuemin={0} aria-valuemax={item.totalStops ?? 1}
                      aria-label={tr("Completed or skipped stops", "المواقع المكتملة أو المتخطاة")}
                      className="h-2 overflow-hidden rounded-full bg-slate-200">
                      <div className="h-2 rounded-full bg-emerald-500"
                        style={{ width: item.progressPercent + "%" }} />
                    </div>
                  ) : null}
                  {item.unfinishedStops !== null && item.totalStops !== null && item.totalStops > 0 ? (
                    <p className="mt-2 text-sm font-semibold text-emerald-800">
                      {tr(String(item.unfinishedStops) + " unfinished stops", "متبقي " + item.unfinishedStops + " مواقع")}
                    </p>
                  ) : null}
                </Link>
              );
            })}
          </div>
        )}

        {completedAssignedRoutes.length ? (
          <SectionCard>
            <div className="p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">{tr("Recent completed routes", "الجولات المكتملة مؤخراً")}</h2>
                  <p className="mt-1 text-sm text-slate-500">{tr("Recent work history","سجل العمل الأخير")}</p>
                </div>
                <SecondaryButton href="/operator/routes">{tr("View all routes","كل الجولات")}</SecondaryButton>
              </div>
              <div className="mt-4 space-y-3">
              {completedAssignedRoutes.map((route) => {
                const item = routeQueueItem(route, todayTripoli, true);
                return (
                  <Link
                    key={route.id}
                    href={`/operator/routes/${route.id}`}
                    className="block rounded-lg border border-slate-200 bg-white px-4 py-3 transition hover:shadow-sm"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="font-semibold text-slate-900">{route.route_date}</div>
                          <div className="mt-1 text-sm text-slate-500">{item.doneStops === null
                            ? tr("Stop progress unavailable", "تقدم المواقع غير متاح")
                            : item.totalStops === 0
                              ? tr("No stops configured", "لا توجد مواقع مسجلة")
                              : tr(String(item.doneStops) + "/" + item.totalStops + " completed or skipped",
                                item.doneStops + "/" + item.totalStops + " مكتمل أو متخطى")}</div>
                        </div>
                        <div className="shrink-0">
                          <StatusBadge status={routeDisplayStatus(route.status, route.operator_id)} />
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>
          </SectionCard>
        ) : null}

        <WorkspaceDisclosure title={tr("Route workflow", "خطوات الجولة")}>
            <div className="mt-3 grid gap-3 text-sm text-slate-600 md:grid-cols-5">
              {[tr("Pick stock","استلم المخزون"),tr("Visit stops","زر المواقع"),tr("Fill machines","عبّئ الماكينات"),tr("Record cash","سجّل النقد"),tr("Return leftovers","أعد المتبقي")].map((step) => (
                <div key={step} className="rounded-lg border border-slate-200 bg-white p-3 font-medium text-slate-800">
                  {step}
                </div>
              ))}
            </div>
        </WorkspaceDisclosure>
      </div>
    </>
  );
}

