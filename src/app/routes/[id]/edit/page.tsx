import { ErrorState, PageHeader, SecondaryButton } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canAccessPath, isOwnerAdminRole } from "@/lib/authz";
import { formatMachineDisplayName } from "@/lib/machine-site-display";
import { getServerI18n } from "@/lib/i18n/server";
import { isActiveRouteStatus, isPickupConfirmedStatus, isRouteItemsEditableStatus } from "@/lib/route-workflow";
import { RouteItemEditor } from "./RouteItemEditor";
import { redirect } from "next/navigation";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { ROUTE_RESERVATION_STATUSES } from "@/lib/route-workflow";

export const dynamic = "force-dynamic";

type ProductOptionRow = {
  id: string;
  name: string;
  sku?: string | null;
  category?: string | null;
  image_url?: string | null;
};

function isMissingColumn(error: unknown, columns: string[]) {
  const text = ["code", "message", "details", "hint"].map((key) => String((error as Record<string, unknown> | null)?.[key] ?? "")).join(" ").toLowerCase();
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  if (!["42703", "PGRST204"].includes(code) && !text.includes("schema cache") && !text.includes("column")) return false;
  return columns.some((column) => text.includes(column.toLowerCase()));
}

export default async function RouteEditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error = "" } = await searchParams;
  const { locale } = await getServerI18n();
  const profile = await getCurrentProfile();
  if (!profile || !isOwnerAdminRole(profile) || !canAccessPath({ id: profile.id, role: profile.role, roles: profile.roles, canAddProducts: profile.can_add_products, teamMemberId: profile.team_member_id, activeStatus: profile.active_status }, "/routes")) {
    redirect("/unauthorized");
  }

  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) {
    return <ErrorState title={locale === "ar" ? "الجولة غير متاحة" : "Route unavailable"} body={locale === "ar" ? "لم يتم إعداد Supabase، لذلك لا يمكن تعديل عناصر الجولة." : "Supabase is not configured, so route items cannot be edited."} action={<SecondaryButton href="/routes">{locale === "ar" ? "العودة إلى الجولات" : "Back to routes"}</SecondaryButton>} />;
  }

  const { data: route, error: routeError } = await supabase
    .from("routes")
    .select("id, route_date, status, started_at, completed_at, cancelled_at, operator_id")
    .eq("id", id)
    .maybeSingle();

  if (routeError) {
    console.error("[routes:edit] Failed to load route", { id, error: routeError });
  }

  if (!route) {
    return (
      <ErrorState
        title={locale === "ar" ? "لم يتم العثور على الجولة" : "Route not found"}
        body={locale === "ar" ? "قد تكون الجولة حُذفت أو قد لا تملك صلاحية تعديلها." : "The route may have been deleted or you may not have permission to edit it."}
        action={<SecondaryButton href="/routes">{locale === "ar" ? "العودة إلى الجولات" : "Back to routes"}</SecondaryButton>}
      />
    );
  }

  const { data: stops, error: stopsError } = await supabase
    .from("route_stops")
    .select("id, stop_order, machine_id, status")
    .eq("route_id", id)
    .order("stop_order", { ascending: true });
  if (stopsError) {
    console.error("[routes:edit] Failed to load route stops", { id, error: stopsError });
  }

  const stopRows = stops ?? [];
  const machineIds = Array.from(new Set(stopRows.map((stop: any) => String(stop.machine_id ?? "")).filter(Boolean)));
  const { data: machines, error: machinesError } = machineIds.length
    ? await supabase.from("machines").select("id, name, machine_code, location:locations(id, name)").in("id", machineIds)
    : { data: [], error: null };
  if (machinesError) {
    console.error("[routes:edit] Failed to load machines", { id, error: machinesError });
  }

  const { data: stopItems, error: stopItemsError } = await supabase
    .from("route_stop_items")
    .select("id, route_stop_id, machine_id, product_id, planned_quantity, picked_quantity, source, notes, created_at, checked_at, is_checked")
    .eq("route_id", id)
    .order("created_at", { ascending: true });
  if (stopItemsError) {
    console.error("[routes:edit] Failed to load route stop items", { id, error: stopItemsError });
  }

  let products: ProductOptionRow[] = [];
  let productsError: unknown = null;
  let productQuery: { data: ProductOptionRow[] | null; error: unknown } = await supabase.from("products").select("id, name, sku, category, image_url").eq("active", true).order("name");
  if (productQuery.error && isMissingColumn(productQuery.error, ["image_url"])) {
    productQuery = await supabase.from("products").select("id, name, sku, category").eq("active", true).order("name");
  }
  if (productQuery.error && isMissingColumn(productQuery.error, ["category"])) {
    productQuery = await supabase.from("products").select("id, name, sku").eq("active", true).order("name");
  }
  if (productQuery.error && isMissingColumn(productQuery.error, ["sku"])) {
    productQuery = await supabase.from("products").select("id, name").eq("active", true).order("name");
  }
  if (productQuery.error) {
    productsError = productQuery.error;
    console.error("[routes:edit] Failed to load products", { id, error: productsError });
  } else {
    products = productQuery.data ?? [];
  }

  // Use the same inventory sources as the create-route workspace. Never treat an
  // unavailable read as zero stock; these values are planning guidance only.
  const planningClient = getSupabaseAdminClient() ?? supabase;
  const [warehouseResult, reservedResult, laneResult] = await Promise.all([
    planningClient.from("route_storage_stock_by_product").select("product_id, quantity_on_hand"),
    planningClient.from("route_stock_lines").select("route_id, product_id, planned_qty, picked_qty, route:routes!inner(status)")
      .in("route.status", [...ROUTE_RESERVATION_STATUSES]).neq("route_id", id),
    machineIds.length
      ? planningClient.from("latest_vms_stock_by_slot").select("machine_id, slot_code, product_id, current_qty, capacity, captured_at").in("machine_id", machineIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const stockAvailable = !warehouseResult.error && !reservedResult.error;
  const reserved = new Map<string, number>();
  for (const row of reservedResult.data ?? []) {
    const key = String(row.product_id);
    reserved.set(key, (reserved.get(key) ?? 0) + Math.max(0, Number(row.planned_qty ?? 0) - Number(row.picked_qty ?? 0)));
  }
  const warehouse = new Map<string, number>();
  for (const row of warehouseResult.data ?? []) {
    const key = String(row.product_id);
    warehouse.set(key, (warehouse.get(key) ?? 0) + Number(row.quantity_on_hand ?? 0));
  }
  const availableStock = stockAvailable ? Object.fromEntries(products.map(product => [
    product.id, Math.max(0, (warehouse.get(product.id) ?? 0) - (reserved.get(product.id) ?? 0)),
  ])) : null;
  const laneRows = laneResult.error ? null : (laneResult.data ?? []).map(row => ({
    machineId: String(row.machine_id), productId: row.product_id ? String(row.product_id) : null,
    code: String(row.slot_code), current: row.current_qty == null ? null : Number(row.current_qty),
    capacity: row.capacity == null ? null : Number(row.capacity), capturedAt: row.captured_at ?? null,
  }));

  if (stopsError || machinesError || stopItemsError || productsError) {
    return <ErrorState title={locale === "ar" ? "تعذر تحميل بيانات الجولة" : "Route planning data unavailable"} body={locale === "ar" ? "أعد المحاولة قبل تعديل العناصر لتجنب حفظ بيانات غير مكتملة." : "Retry before editing to avoid saving an incomplete route."} action={<SecondaryButton href={`/routes/${id}/edit`}>{locale === "ar" ? "إعادة المحاولة" : "Retry"}</SecondaryButton>} />;
  }

  const machineById = new Map((machines ?? []).map((machine: any) => [machine.id, machine]));
  const stopOptions = stopRows.map((stop: any) => ({
    id: String(stop.id),
    machineId: String(stop.machine_id ?? ""),
    label: formatMachineDisplayName(machineById.get(String(stop.machine_id ?? "")) ?? null, { includeArea: true }),
    stopOrder: Number(stop.stop_order ?? 0),
    status: String(stop.status ?? "pending"),
  }));
  const initialRows = (stopItems ?? []).map((item: any) => ({
    clientKey: String(item.id ?? `${item.route_stop_id ?? "row"}-${item.product_id ?? "product"}`),
    routeStopItemId: String(item.id ?? ""),
    routeStopId: String(item.route_stop_id ?? ""),
    productId: String(item.product_id ?? ""),
    quantity: Number(item.planned_quantity ?? 0),
    pickedQuantity: Number(item.picked_quantity ?? 0),
    notes: String(item.notes ?? ""),
    source: String(item.source ?? "manual_admin_assignment"),
    createdAt: item.created_at ?? null,
    checkedAt: item.checked_at ?? null,
    isChecked: Boolean(item.is_checked),
  }));

  const preparationMode = initialRows.every((row) => Number(row.quantity ?? 0) <= 0);

  const warningMessage = isPickupConfirmedStatus(route.status)
    ? (locale === "ar"
      ? "تم الاستلام سابقًا. إذا زدت كمية لمنتج في محطة تم استلامها، سيظهر للمشغّل الفرق فقط كاستلام إضافي؛ الكمية السابقة لن تتكرر وحالة الجولة لن ترجع للخلف."
      : "Pickup was already confirmed. If you increase a product on an already-picked stop, the operator will see only the difference as an additional pickup; the earlier pickup will not repeat and the route state will not roll back.")
    : isActiveRouteStatus(route.status) || ["started", "filling", "machine_filling"].includes(String(route.status ?? ""))
      ? (locale === "ar"
        ? "الجولة بدأت بالفعل. زيادات الكميات على المحطات التي تم استلامها ستظهر كاستلام إضافي فقط."
        : "The route has already started. Quantity increases on already-picked stops will appear only as an additional pickup.")
      : null;

  const readOnly = !isRouteItemsEditableStatus(route.status);

  return (
    <div className="space-y-6">
      <PageHeader
        title={preparationMode ? (locale === "ar" ? "تجهيز منتجات الجولة في المخزن" : "Prepare route products at storage") : (locale === "ar" ? "تعديل عناصر الجولة" : "Edit route items")}
        subtitle={preparationMode ? (locale === "ar" ? "أضف المنتجات والكميات الدقيقة الآن. سيبني Snacky OS قائمة التحميل من دون تحريك المخزون حتى تأكيد التحميل." : "Add the exact products and quantities now. Snacky OS builds the pick list without moving inventory until pickup is confirmed.") : (locale === "ar" ? "حدّث عناصر الجولة والكميات من دون إنشاء حركات مخزون تلقائيًا." : "Update route items and quantities without creating inventory movements automatically.")}
        breadcrumbs={[{ label: locale === "ar" ? "الجولات" : "Routes", href: "/routes" }, { label: `Route ${route.route_date}` }, { label: locale === "ar" ? "تعديل عناصر الجولة" : "Edit route items" }]}
        action={<SecondaryButton href={`/routes/${id}`}>{locale === "ar" ? "العودة إلى الجولة" : "Back to route"}</SecondaryButton>}
      />

      {error ? <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-medium text-rose-800">{error}</div> : null}
      {productsError ? <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{locale === "ar" ? "تعذر تحميل بعض تفاصيل المنتجات. يمكنك الاستمرار في تعديل عناصر الجولة." : "Some product details could not load. You can still edit the route items."}</div> : null}
      {stopItemsError ? <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{locale === "ar" ? "تعذر تحميل عناصر الجولة بشكل كامل. ستظل البيانات الموجودة ظاهرة حيثما أمكن." : "Route items could not be loaded cleanly. Existing data is still shown where possible."}</div> : null}

      <RouteItemEditor
        routeId={id}
        routeStatus={String(route.status ?? "")}
        routeStartedAt={route.started_at ?? null}
        readOnly={readOnly}
        stops={stopOptions}
        products={products.map((product) => ({ id: product.id, name: product.name, sku: product.sku ?? null, category: product.category ?? null, imageUrl: product.image_url ?? null }))}
        availableStock={availableStock}
        laneRows={laneRows}
        initialRows={initialRows}
        warningMessage={warningMessage}
        preparationMode={preparationMode}
      />
    </div>
  );
}
