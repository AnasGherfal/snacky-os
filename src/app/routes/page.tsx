import { WorkspaceDisclosure } from "@/components/ui";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PaginationControls } from "@/components/PaginationControls";
import { DataTable, EmptyState, ErrorState, MobileCardList, MobileField, MobileRecordCard, PageHeader, PrimaryButton, SecondaryButton, StatusBadge } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canAccessPath, isAdminRole } from "@/lib/authz";
import { cleanSearchParams, getPagination, SearchParamsRecord } from "@/lib/pagination";
import { isActiveRouteStatus, isCompletedRouteStatus, isTerminalRouteStatus, routeDisplayStatus } from "@/lib/route-workflow";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { getServerI18n } from "@/lib/i18n/server";
import { formatMachineDisplayName } from "@/lib/machine-site-display";
import { loadRouteListSupport } from "@/lib/route-list-support";
import { loadPreparedRoutePreview, tripoliPreviewDay } from "@/lib/nightly-route-preview";

export const dynamic = "force-dynamic";

type RoutesI18n = {
  t: (key: string, fallback?: string) => string;
  locale: "en" | "ar";
};

function errorSummary(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const row = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  return { code: row.code ?? null, message: row.message ?? null, details: row.details ?? null, hint: row.hint ?? null };
}

function missingDbObjectName(error: unknown) {
  const summary = errorSummary(error);
  const text = [summary?.code, summary?.message, summary?.details, summary?.hint].map(value => String(value ?? "")).join(" ");
  return text.match(/relation "([^"]+)"/i)?.[1] ?? text.match(/column "([^"]+)"/i)?.[1] ?? null;
}

function logRouteLoaderIssue({ step, query, error, context, optional = false }: {
  step: string; query: string; error: unknown; context: Record<string, unknown>; optional?: boolean;
}) {
  const summary = errorSummary(error);
  (optional ? console.warn : console.error)("[routes] " + step + " failed", {
    ...context, loader_step: step, loader_query: query, optional_data_failed: optional,
    db_error_code: summary?.code ?? null, db_error_message: summary?.message ?? null,
    db_error_details: summary?.details ?? null, db_error_hint: summary?.hint ?? null,
    missing_relation_or_column: missingDbObjectName(error),
  });
}

function routeCreatedTime(value: unknown, locale: RoutesI18n["locale"]) {
  if (!value) return "-";
  return new Date(String(value)).toLocaleTimeString(locale === "ar" ? "ar-LY" : "en-US", { hour: "2-digit", minute: "2-digit" });
}

function routeStatusLabel(status: string | null | undefined, locale: RoutesI18n["locale"]) {
  const value = String(status ?? "").toLowerCase();
  if (locale !== "ar") {
    if (value === "in_progress") return "In progress";
    if (value === "assigned") return "Assigned";
    if (value === "completed") return "Completed";
    if (value === "cancelled" || value === "canceled") return "Cancelled";
    if (value === "available") return "Available";
    if (value === "draft") return "Draft";
    return value || "Unknown";
  }
  if (value === "in_progress") return "قيد التنفيذ";
  if (value === "assigned") return "مسندة";
  if (value === "completed") return "مكتملة";
  if (value === "cancelled" || value === "canceled") return "ملغاة";
  if (value === "available") return "متاحة";
  if (value === "draft") return "مسودة";
  return "غير معروف";
}

export default async function RoutesPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const { t, locale } = await getServerI18n();
  const profile = await getCurrentProfile();
  if (!profile || !canAccessPath({ id: profile.id, role: profile.role, roles: profile.roles, canAddProducts: profile.can_add_products, teamMemberId: profile.team_member_id, activeStatus: profile.active_status }, "/routes")) {
    redirect("/unauthorized");
  }
  const canReviewInventory = isAdminRole(profile);
  const canPlan=canAccessPath({id:profile.id,role:profile.role,roles:profile.roles,canAddProducts:profile.can_add_products,teamMemberId:profile.team_member_id,activeStatus:profile.active_status},"/routes/new");
  const prepared=canPlan?await loadPreparedRoutePreview(tripoliPreviewDay().date).catch(()=>null):null;
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) return <ErrorState title={t("Routes unavailable")} body={t("Supabase is not configured, so Snacky OS cannot load routes.")} />;
  const params = cleanSearchParams(await searchParams);
  const { page, pageSize, from, to } = getPagination(params);
  const loaderContext = {
    page_module: "src/app/routes/page.tsx", current_user_id: profile.id, current_user_role: profile.role,
    operator_profile_id: profile.team_member_id ?? null, route_status_filter: "all", assignment_filter: "all", page, page_size: pageSize,
  };
  const { data: routes, count, error: routesError } = await supabase
    .from("routes")
    .select("id, route_date, status, operator_id, created_at", { count: "exact" })
    .order("route_date", { ascending: false })
    .order("created_at", { ascending: false })
    .range(from, to);
  if (routesError) {
    logRouteLoaderIssue({ step: "load_routes", query: "routes", error: routesError, context: loaderContext });
    return <ErrorState title={t("Could not load routes")} body={t("Snacky OS could not load route records from Supabase.")} action={<SecondaryButton href="/routes">{t("Retry")}</SecondaryButton>} />;
  }
  const routeRows = routes ?? [];
  const operatorIds = Array.from(new Set(routeRows.map((route: any) => route.operator_id).filter(Boolean))) as string[];
  const routeIds = routeRows.map((route: any) => route.id) as string[];
  // Keep the existing authorization boundary: support reads use only IDs from
  // the authenticated, RLS-filtered route page. No global cache is introduced.
  const supportClient = getSupabaseAdminClient() ?? supabase;
  const support = await loadRouteListSupport(supportClient, routeIds, operatorIds);
  const operatorNotesResult = canReviewInventory && routeIds.length
    ? await supportClient.from("route_inventory_reconciliations")
        .select("id, route_id, reason, created_at")
        .in("route_id", routeIds)
        .not("reason", "is", null)
        .order("created_at", { ascending: false })
        .limit(100)
    : { data: [], error: null };
  if (operatorNotesResult.error) {
    logRouteLoaderIssue({ step: "load_operator_notes", query: "route_inventory_reconciliations", error: operatorNotesResult.error, context: loaderContext, optional: true });
  }
  const routeNotes = (operatorNotesResult.data ?? [])
    .filter((note: any) => {
      const value = String(note.reason ?? "").trim();
      return value.length > 1 && /[\p{L}\p{N}]/u.test(value);
    });
  const notesByRouteId = new Map<string, string>();
  for (const note of routeNotes) {
    if (!notesByRouteId.has(note.route_id)) notesByRouteId.set(note.route_id, String(note.reason).trim());
  }
  const { data: operators, error: operatorsError } = support.operators;
  const { data: stops, error: stopsError, machineError: stopMachinesError } = support.stops;
  if (operatorsError) logRouteLoaderIssue({ step: "load_route_operators", query: "team_members", error: operatorsError, context: loaderContext, optional: true });
  if (stopsError) logRouteLoaderIssue({ step: "load_route_stop_counts", query: "route_stops", error: stopsError, context: loaderContext, optional: true });
  if (stopMachinesError) logRouteLoaderIssue({ step: "load_route_stop_machines", query: "machines", error: stopMachinesError, context: loaderContext, optional: true });
  const operatorById = new Map((operators ?? []).map(operator => [operator.id, operator]));
  const stopsByRouteId = new Map<string, number>();
  const stopNamesByRouteId = new Map<string, string[]>();
  if (!stopsError) {
    (stops ?? []).forEach(stop => {
      stopsByRouteId.set(stop.route_id, (stopsByRouteId.get(stop.route_id) ?? 0) + 1);
      const machine = Array.isArray(stop.machine) ? stop.machine[0] : stop.machine;
      const label = machine ? formatMachineDisplayName(machine, { includeArea: true }) : `Machine ${String(stop.machine_id ?? "").slice(0, 8)}`;
      stopNamesByRouteId.set(stop.route_id, [...(stopNamesByRouteId.get(stop.route_id) ?? []), label]);
    });
  }
  const initialGroups = [
    { title: locale === "ar" ? "غير مسندة / متاحة" : "Unassigned / Available", rows: routeRows.filter((route: any) => !route.operator_id && !isTerminalRouteStatus(route.status)) },
    { title: locale === "ar" ? "قيد التنفيذ" : "In progress", rows: routeRows.filter((route: any) => isActiveRouteStatus(route.status)) },
    { title: locale === "ar" ? "الجولات المسندة" : "Assigned routes", rows: routeRows.filter((route: any) => route.operator_id && !isActiveRouteStatus(route.status) && !isTerminalRouteStatus(route.status)) },
    { title: locale === "ar" ? "مكتملة" : "Completed", rows: routeRows.filter((route: any) => isCompletedRouteStatus(route.status)) },
  ];
  const groupedRouteIds = new Set(initialGroups.flatMap(group => group.rows.map((route: any) => route.id)));
  const otherRoutes = routeRows.filter((route: any) => !groupedRouteIds.has(route.id));
  const groups = [...initialGroups, { title: locale === "ar" ? "ملغاة / حالات أخرى" : "Cancelled / Other statuses", rows: otherRoutes }].filter(group => group.rows.length);

  const renderRouteCards = (rows: any[]) => (
    <MobileCardList>
      {rows.map((route: any) => (
        <MobileRecordCard key={route.id}>
          <div className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-words text-base font-semibold text-slate-900">{route.route_date} · {routeCreatedTime(route.created_at, locale)}</h2>
              <p className="mt-1 text-sm text-slate-500">{operatorById.get(route.operator_id)?.full_name ?? (locale === "ar" ? "متاحة" : "Available")}</p>
            </div>
            <StatusBadge status={routeDisplayStatus(route.status, route.operator_id)} label={routeStatusLabel(route.status, locale)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <MobileField label={locale === "ar" ? "مواقع الأجهزة" : "Machine stops"}>{(stopNamesByRouteId.get(route.id) ?? []).join(" · ") || "-"}</MobileField>
            <MobileField label={locale === "ar" ? "المسؤول" : "Performer"}>{operatorById.get(route.operator_id)?.full_name ?? (locale === "ar" ? "غير مسندة" : "Unassigned")}</MobileField>
          </div>
          {notesByRouteId.get(route.id) ? (
            <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm">
              <div className="text-xs font-semibold text-sky-900">{locale === "ar" ? "ملاحظة المشغل" : "Operator note"}</div>
              <p dir="auto" className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-slate-800">{notesByRouteId.get(route.id)}</p>
            </div>
          ) : null}
          <Link className="btn-secondary mt-4 w-full" href={`/routes/${route.id}`}>
            {locale === "ar" ? "عرض الجولة" : "View route"}
          </Link>
        </MobileRecordCard>
      ))}
    </MobileCardList>
  );

  const renderRouteTable = (rows: any[]) => (
    <DataTable className="hidden md:block" headers={locale === "ar" ? ["التاريخ والوقت", "المسؤول", "الحالة", "مواقع الأجهزة", "ملاحظة المشغل", "التفاصيل"] : ["Date & time", "Performer", "Status", "Machine stops", "Operator note", "Details"]}>
      {rows.map((route: any) => (
        <tr key={route.id}>
          <td><div>{route.route_date}</div><div className="text-xs text-slate-500">{routeCreatedTime(route.created_at, locale)}</div></td>
          <td>{operatorById.get(route.operator_id)?.full_name ?? (locale === "ar" ? "غير مسندة" : "Unassigned")}</td>
          <td><StatusBadge status={routeDisplayStatus(route.status, route.operator_id)} label={routeStatusLabel(route.status, locale)} /></td>
          <td><div className="max-w-xl text-sm">{(stopNamesByRouteId.get(route.id) ?? []).join(" · ") || "-"}</div><div className="text-xs text-slate-500">{stopsError ? "—" : stopsByRouteId.get(route.id) ?? 0} {locale === "ar" ? "موقع" : "stops"}</div></td>
          <td><div dir="auto" className="max-w-sm line-clamp-2 whitespace-pre-wrap break-words text-sm text-slate-700">{notesByRouteId.get(route.id) ?? "—"}</div></td>
          <td><Link className="link-secondary" href={`/routes/${route.id}`}>{locale === "ar" ? "عرض الجولة" : "View route"}</Link></td>
        </tr>
      ))}
    </DataTable>
  );

  return (
    <>
      <PageHeader title={locale === "ar" ? "الجولات" : "Routes"}
        subtitle={locale === "ar" ? "خطط جولات التعبئة، وعيّن المشغلين، وتابع مواقع الأجهزة." : "Plan refill routes, assign operators, and track machine stops."}
        action={<PrimaryButton href="/routes/new">{locale === "ar" ? "إنشاء جولة" : "Create route"}</PrimaryButton>} />
      {prepared?<section className="rounded-xl border border-slate-200 bg-white p-4 space-y-2"><h2 className="font-semibold">{locale==="ar"?"جولة اليوم جاهزة للمراجعة":"Today’s automatic route is prepared"}</h2><p className="text-sm text-slate-600">{prepared.routeDate} · {prepared.plan.autoMachineIds.length} {locale==="ar"?"ماكينات":"machines"} · {prepared.plan.manualStopItems.reduce((sum,item)=>sum+item.quantity,0)} {locale==="ar"?"قطعة":"units"}</p><p className="text-sm text-slate-600">{locale==="ar"?"مقترح تلقائي، بدون حجز مخزون أو إسناد. يتم تحديثه عند المراجعة إذا لزم الأمر.":"Prepared automatically, not assigned or reserved. Refreshes if needed on review."}</p><PrimaryButton href="/routes/new?prepared=1">{locale==="ar"?"مراجعة وإسناد":"Review and assign"}</PrimaryButton></section>:null}
      <WorkspaceDisclosure title={locale==="ar"?"فلسفة العمل: المرونة والمسؤولية":"Work philosophy: freedom and accountability"}>
        <div className="space-y-2 text-sm">
          <p>{locale==="ar"?"نقيّم النتائج وجودة الخدمة، لا عدد ساعات العمل. نظّم وقتك بحرية مع الالتزام بمواعيد خدمة المواقع والمهام المسندة.":"We evaluate results and service quality, not hours spent. Organize your own time while meeting location service targets and assigned responsibilities."}</p>
          <p>{locale==="ar"?"يجب أن تكون الماكينات جاهزة قبل فترة الطلب. عند انخفاض المخزون أو حدوث عطل، أبلغ الإدارة وبادر بالتدخل حسب الأولوية. تأخير التعبئة إلى ما بعد الذروة لا يحقق الهدف.":"Machines must be ready before demand peaks. Report stock shortages or faults and act according to priority. A refill after the selling window does not meet the objective."}</p>
          <p>{locale==="ar"?"إذا تعذر التنفيذ، أبلغ الإدارة في أقرب وقت لترتيب البديل. لا تعتبر الزيارة مكتملة قبل تنفيذ العمل وتسجيل الكميات والأدلة المطلوبة بدقة. تُراجع الظروف الطارئة بإنصاف، وتُتفق مستحقات التغطية الإضافية مع الإدارة.":"If you cannot complete the work, notify management promptly so coverage can be arranged. Do not mark a visit complete before performing the work and accurately recording quantities and required evidence. Emergencies are reviewed fairly; additional coverage compensation is agreed with management."}</p>
        </div>
      </WorkspaceDisclosure>
      {canReviewInventory ? <WorkspaceDisclosure title={locale==="ar"?"متابعة الجولات والمراجعة":"Route follow-up & review"} hint={routeNotes.length>0?(locale==="ar"?`${routeNotes.length} ملاحظات حديثة`:`${routeNotes.length} recent notes`):undefined}>
        <div className="flex flex-wrap gap-2"><SecondaryButton href="/routes/notes">{locale==="ar"?"ملاحظات المشغلين":"Operator notes"}</SecondaryButton><SecondaryButton href="/routes/inventory-review">{locale==="ar"?"مراجعة فروق المخزون":"Review inventory differences"}</SecondaryButton></div>
      {routeNotes.length > 0 ? (
        <section className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="font-semibold text-sky-950">{locale === "ar" ? "آخر ملاحظات المشغلين" : "Latest operator notes"}</h2>
            <Link href="/routes/notes" className="link-secondary text-sm">{locale === "ar" ? "عرض جميع الملاحظات" : "View all notes"}</Link>
          </div>
          <div className="space-y-2">
            {routeNotes.slice(0, 3).map((note: any) => {
              const relatedRoute = routeRows.find((route: any) => route.id === note.route_id);
              return (
                <div key={note.id} className="rounded-lg bg-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span>{operatorById.get(relatedRoute?.operator_id)?.full_name ?? (locale === "ar" ? "المشغل" : "Operator")} · {relatedRoute?.route_date ?? ""}</span>
                    <Link href={`/routes/${note.route_id}`} className="link-secondary">{locale === "ar" ? "فتح الجولة" : "Open route"}</Link>
                  </div>
                  <p dir="auto" className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-900">{String(note.reason).trim()}</p>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
      </WorkspaceDisclosure> : null}
      {operatorsError || stopsError || stopMachinesError ? <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        {locale === "ar" ? "بعض تفاصيل ملخص الجولات غير متاحة الآن. ما زالت الجولات محمّلة." : "Some route summary details are unavailable right now. Routes are still loaded."}
      </div> : null}
      {!routeRows.length ? <EmptyState title={locale === "ar" ? "لا توجد جولات بعد" : "No routes yet"}
        body={locale === "ar" ? "أنشئ أول جولة تعبئة من التوصيات أو أضف مواقع الأجهزة يدوياً." : "Create your first refill route from recommendations or add machine stops manually."} /> : (
        <div className="space-y-8">
          {groups.map(group => <section key={group.title} className="space-y-3">
            <div className="flex items-center justify-between gap-3"><h2 className="text-base font-semibold text-slate-900">{group.title}</h2><span className="text-sm text-slate-500">{group.rows.length}</span></div>
            {renderRouteCards(group.rows)}{renderRouteTable(group.rows)}
          </section>)}
          <PaginationControls basePath="/routes" searchParams={params} page={page} pageSize={pageSize} totalCount={count ?? 0} itemLabel={locale === "ar" ? "جولات" : "routes"} />
        </div>
      )}
    </>
  );
}
