import { isRouteScopeId } from "@/lib/route-scope-id";
import { getSupabaseAdminClient, getSupabaseServerClient } from "@/lib/supabase-server";
import { NextResponse } from "next/server";
import { getAuthAccessToken, getCurrentProfile } from "@/lib/auth";
import { canAccessOperatorRoute, getEffectivePermissions } from "@/lib/authz";
import { buildOperatorRouteAccessContext } from "@/lib/operator-route-access";
import { completeStop } from "@/lib/operator-actions";
import { parseBanknoteTopup, readBanknoteTopup } from "@/lib/banknote-topup";
import { ROUTE_STOP_PENDING_STATUS } from "@/lib/route-workflow";
import { formatMachineDisplayName } from "@/lib/machine-site-display";
import { normalizeRouteManualSale, type RouteManualSaleRow } from "@/lib/manual-route-sales";
import { enrichMachineQuantityPlanRows } from "@/lib/machine-quantity-confirmation";

function buildDebugDetails({
  profile,
  routeId,
  stopId,
  route,
  stop,
}: {
  profile: Awaited<ReturnType<typeof getCurrentProfile>>;
  routeId: string;
  stopId: string;
  route?: { operator_id?: string | null } | null;
  stop?: { route_id?: string | null } | null;
}) {
  if (process.env.NODE_ENV !== "development") return undefined;

  return {
    authUserId: profile?.id ?? null,
    matchedTeamMemberId: profile?.team_member_id ?? null,
    routeId,
    stopId,
    routeOperatorId: route?.operator_id ?? null,
    routeStopRouteId: stop?.route_id ?? null,
  };
}

type DbErrorLike = { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
type LegacyPickupRow = { id?: string | null; route_stop_id?: string | null; route_stop_item_id?: string | null; machine_id?: string | null; picked_qty?: unknown; is_active?: boolean | null };
type MachineLocationRow = { id?: string | null; name?: string | null };
type MachineRow = { id?: string | null; name?: string | null; machine_display_name?: string | null; machine_code?: string | null; location?: MachineLocationRow | MachineLocationRow[] | null };
type ProductRelationRow = { id?: string | null; name?: string | null };
type StopPlanItemRow = {
  id?: string | null;
  slot_code?: string | null;
  machine_slot_id?: string | null;
  product_id?: string | null;
  planned_quantity?: unknown;
  picked_quantity?: unknown;
  slot_allocations?: unknown;
  source?: string | null;
  created_at?: string | null;
  product?: ProductRelationRow | ProductRelationRow[] | null;
};
type RefillOrderLineRow = {
  id?: string | null;
  slot_code?: string | null;
  machine_slot_id?: string | null;
  product_id?: string | null;
  final_qty_to_take?: unknown;
  suggested_qty?: unknown;
  picked_qty?: unknown;
  slot_allocations?: unknown;
  source?: string | null;
  created_at?: string | null;
  product?: ProductRelationRow | ProductRelationRow[] | null;
};
type RefillOrderFallbackRow = { refill_order_lines?: RefillOrderLineRow[] | null };
type SlotRow = { id?: string | null; slot_code?: string | null; product_id?: string | null };
type FillLineRow = { product_id?: string | null; action_type?: string | null; actual_qty?: unknown; reason?: string | null; notes?: string | null; assigned_product_id?: string | null };
type MovementRow = { product_id?: string | null; quantity?: unknown; related_route_stop_id?: string | null; reason?: string | null; from_entity_type?: string | null; to_entity_type?: string | null };
type RouteBagBalanceRow = { product_id?: string | null; signed_quantity?: unknown };
type ProductOptionRow = { id: string; sku?: string | null; barcode?: string | null; name: string; category?: string | null; brand?: string | null; image_url?: string | null; selling_price?: number | null; current_selling_price_lyd?: number | null; vms_selling_price_lyd?: number | null };
type MachineProductSignalRow = {
  product_id?: string | null;
  import_batch_id?: string | null;
  slot_code?: string | null;
  vms_product_id?: string | null;
  vms_product_name?: string | null;
  current_qty?: number | string | null;
  capacity?: number | string | null;
  captured_at?: string | null;
};
type MachineVmsPriceRow = {
  product_id?: string | null;
  slot_code?: string | null;
  vms_selling_price_lyd?: number | string | null;
  product_image_url?: string | null;
};
type MachineIssueRow = {
  id: string;
  issue_type?: string | null;
  priority?: string | null;
  status?: string | null;
  description?: string | null;
  created_at?: string | null;
};
type AdjustmentRow = {
  id: string;
  adjustment_type?: string | null;
  product_id?: string | null;
  product_name?: string | null;
  quantity?: unknown;
  reason?: string | null;
  notes?: string | null;
  photo_url?: string | null;
  status?: string | null;
  created_at?: string | null;
  product?: ProductOptionRow | ProductOptionRow[] | null;
};
type PlannedProductLine = {
  refillOrderLineId: string | null;
  routeStopItemId?: string | null;
  machineSlotId?: string | null;
  slotCodes: Set<string>;
  productId: string;
  productName: string;
  currentQty: number;
  slotAllocations: Array<{
    machine_slot_id?: string | null;
    slot_code?: string | null;
    current_qty?: unknown;
    final_take_qty?: unknown;
    recommended_take_qty?: unknown;
  }>;
  assignedQty: number;
  pickedForStopQty: number | null;
  parQty: number;
  filledQty: number | null;
  source?: string | null;
  createdAt?: string | null;
  availableQty?: number;
};
type RefillLineItem = {
  refillOrderLineId: string | null;
  routeStopItemId?: string | null;
  machineSlotId?: string | null;
  slotCode: string;
  productId: string;
  productName: string;
  currentQty: number;
  slotAllocations: PlannedProductLine["slotAllocations"];
  assignedQty: number;
  pickedForStopQty: number | null;
  parQty: number;
  filledQty: number | null;
  reason: string | null;
  notes: string | null;
  sourceLabel?: string | null;
  hasExactLanePlan?: boolean;
  createdAt?: string | null;
  availableQty?: number;
  vmsSalePriceLyd?: number | null;
  vmsSlotPrices?: Array<{ slotCode: string; priceLyd: number }>;
};

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function isMissingTable(error: DbErrorLike | null | undefined, tableName: string) {
  return error?.code === "PGRST205" && String(error?.message ?? "").includes(tableName);
}

function isMissingColumn(error: DbErrorLike | null | undefined, columns: string[]) {
  const code = String(error?.code ?? "");
  const text = [error?.code, error?.message, error?.details, error?.hint].map((value) => String(value ?? "")).join(" ").toLowerCase();
  if (!["42703", "PGRST204"].includes(code) && !text.includes("schema cache") && !text.includes("column")) return false;
  return columns.some((column) => text.includes(column.toLowerCase()));
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const row = error as { message?: unknown; details?: unknown; hint?: unknown };
    return String(row.message ?? row.details ?? row.hint ?? "Unknown database error");
  }
  return "Unknown database error";
}

function errorSummary(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const row = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  return {
    code: row.code ?? null,
    message: row.message ?? null,
    details: row.details ?? null,
    hint: row.hint ?? null,
  };
}

function logOptionalStopDataIssue({
  step,
  query,
  routeId,
  stopId,
  profile,
  route,
  stop,
  error,
}: {
  step: string;
  query: string;
  routeId: string;
  stopId: string;
  profile: Awaited<ReturnType<typeof getCurrentProfile>>;
  route?: { operator_id?: string | null; status?: string | null } | null;
  stop?: { route_id?: string | null; machine_id?: string | null; status?: string | null } | null;
  error: unknown;
}) {
  const summary = errorSummary(error);
  console.warn("[operator:stop-data] Optional route stop data failed", {
    loader_step: step,
    loader_query: query,
    optional_data_failed: true,
    route_id: routeId,
    stop_id: stopId,
    current_user_id: profile?.id ?? null,
    current_user_role: profile?.role ?? null,
    current_user_roles: profile?.roles ?? [],
    operator_profile_id: profile?.team_member_id ?? null,
    route_status: route?.status ?? null,
    assigned_operator_id: route?.operator_id ?? null,
    stop_status: stop?.status ?? null,
    stop_route_id: stop?.route_id ?? null,
    machine_id: stop?.machine_id ?? null,
    db_error_code: summary?.code ?? null,
    db_error_message: summary?.message ?? null,
    db_error_details: summary?.details ?? null,
    db_error_hint: summary?.hint ?? null,
  });
}

function responseStatusForCompleteStop(result: { success: boolean; error?: string; code?: string }) {
  if (result.success) return 200;
  const code = String(result.code ?? "");
  if (code === "BANKNOTE_TOPUP_REQUIRED" || code === "OPERATOR_SELF_REVIEW_REQUIRED" || code === "PHYSICAL_REFILL_CONFIRMATION_REQUIRED") return 428;
  const text = `${code} ${result.error ?? ""}`.toLowerCase();
  if (text.includes("session") || text.includes("sign in")) return 401;
  if (code === "42501" || text.includes("permission") || text.includes("authorized")) return 403;
  if (text.includes("already completed") || text.includes("completed/canceled") || text.includes("not in progress") || text.includes("duplicate")) return 409;
  if (text.includes("required") || text.includes("invalid") || text.includes("missing") || text.includes("cannot exceed")) return 400;
  return 500;
}

function jsonHeaders() {
  return { "Content-Type": "application/json; charset=utf-8" };
}

function payloadByteSize(text: string, fallbackHeader: string | null) {
  const fallback = Number(fallbackHeader ?? 0);
  if (Number.isFinite(fallback) && fallback > 0) return fallback;
  return new TextEncoder().encode(text).length;
}

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value ?? "").trim());
}

type CompleteStopArgs = Parameters<typeof completeStop>[0];
type CompleteStopPayload = Partial<CompleteStopArgs> & { clientSubmissionId?: unknown };

function movementQuantity(value: unknown) {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function machineFillDelta(movement: MovementRow) {
  const qty = movementQuantity(movement?.quantity);
  if (movement?.reason === "manual_correction" && movement?.from_entity_type === "machine" && movement?.to_entity_type === "operator_bag") return -qty;
  return qty;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; stopId: string }> }
) {
  const { id: routeId, stopId } = await params;
  const catalogOnly = new URL(request.url).searchParams.get("catalog") === "all";
  if (!isRouteScopeId(routeId) || !isRouteScopeId(stopId)) {
    return NextResponse.json({ success: false, code: "INVALID_ROUTE_SCOPE", error: "Invalid route or stop id." }, { status: 400, headers: jsonHeaders() });
  }
  const accessToken = await getAuthAccessToken();
  const supabase = getSupabaseServerClient(accessToken);
  const profile = await getCurrentProfile();
  if (!accessToken || !profile) {
    return NextResponse.json({success:false,code:"SESSION_EXPIRED",error:"Sign in again to load this visit."},
      {status:401,headers:jsonHeaders()});
  }
  const routeAccessProfile = await buildOperatorRouteAccessContext(supabase, profile);

  if (!supabase) {
    return NextResponse.json({ error: "Database not available" }, { status: 500 });
  }

  let route: { id: string; operator_id: string | null; status?: string | null; started_at?: string | null } | null = null;
  let stop: { arrived_at?: string | null; id: string; route_id: string; machine_id: string; stop_order: number; status: string } | null = null;

  try {
    const { data: routeRow, error: routeError } = await supabase
      .from("routes")
      .select("id, operator_id, status, started_at")
      .eq("id", routeId)
      .maybeSingle();
    if (routeError) throw routeError;
    route = routeRow;

    if (!route) {
      return NextResponse.json(
        {
          error: "Route not found",
          code: "ROUTE_NOT_FOUND",
          debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
        },
        { status: 404 },
      );
    }

    const { data: stopRow, error: stopError } = await supabase
      .from("route_stops")
      .select("id, route_id, machine_id, stop_order, status, arrived_at")
      .eq("id", stopId)
      .maybeSingle();
    if (stopError) throw stopError;
    stop = stopRow;

    if (!stop) {
      return NextResponse.json(
        {
          error: "Stop not found",
          code: "STOP_NOT_FOUND",
          debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
        },
        { status: 404 },
      );
    }

    if (stop.route_id !== routeId) {
      return NextResponse.json(
        {
          error: "This stop does not belong to the route in the URL.",
          code: "STOP_ROUTE_MISMATCH",
          debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
        },
        { status: 409 },
      );
    }

    if (!canAccessOperatorRoute(routeAccessProfile, route.operator_id)) {
      return NextResponse.json(
        {
          error: "This route is not assigned to you.",
          code: "UNAUTHORIZED",
          debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
        },
        { status: 403 },
      );
    }

    // This read happens only after route assignment is verified. Use the
    // server-only client so security-invoker reporting views do not require
    // broad raw VMS access for the operator role.
    const operationalReadClient = getSupabaseAdminClient() ?? supabase;

    if (new URL(request.url).searchParams.get("xyStatus")==="1") {
      const [labels,counts]=await Promise.all([
        operationalReadClient.from("xy_pending_slot_changes")
          .select("id,slot_code,target_product_id,target_vms_product_id,target_stock_qty,final_qty,target_price_lyd,status,last_error,created_at")
          .eq("route_id",routeId).eq("route_stop_id",stopId).order("created_at",{ascending:false}),
        operationalReadClient.from("xy_stop_quantity_syncs")
          .select("slot_code,product_request_id,target_qty,target_price_lyd,update_stock,status,last_error,created_at")
          .eq("route_id",routeId).eq("route_stop_id",stopId),
      ]);
      if(labels.error||counts.error)return NextResponse.json({error:"Status unavailable"},{status:503});
      const ids=[...new Set(labels.data.map(r=>r.target_product_id))];
      const products=ids.length?await operationalReadClient.from("products").select("id,name,current_selling_price_lyd").in("id",ids):null;
      const sanitize=(row:{last_error:string|null})=>({...row,last_error:/offline|设备不在线/i.test(row.last_error??"")?"offline":null});
      return NextResponse.json({labels:labels.data.map(sanitize),counts:counts.data.map(sanitize),products:products?.data??[]},
        {headers:{"Cache-Control":"private, no-store"}});
    }

    if (stop.status === ROUTE_STOP_PENDING_STATUS) {
      let { data: legacyPickupRows, error: legacyPickupError }: { data: LegacyPickupRow[] | null; error: DbErrorLike | null } = await supabase
        .from("route_pick_list_items")
        .select("id, route_stop_id, route_stop_item_id, machine_id, picked_qty, is_active")
        .eq("route_id", routeId)
        .gt("picked_qty", 0);
      legacyPickupRows = (legacyPickupRows ?? []).filter((row) => row.is_active !== false);

      if (legacyPickupError && isMissingColumn(legacyPickupError, ["route_stop_id", "route_stop_item_id", "machine_id"])) {
        const fallback = await supabase
          .from("route_pick_list_items")
          .select("id, picked_qty, is_active")
          .eq("route_id", routeId)
          .gt("picked_qty", 0);
        legacyPickupRows = fallback.data ? fallback.data.filter((row: LegacyPickupRow) => row.is_active !== false).map((row: LegacyPickupRow) => ({ ...row, route_stop_id: null, route_stop_item_id: null, machine_id: null })) : null;
        legacyPickupError = fallback.error;
      }

      const hasLegacyRoutePickup = !legacyPickupError && (legacyPickupRows ?? []).some((row) => {
        const rowStopId = row.route_stop_id ? String(row.route_stop_id) : null;
        const rowMachineId = row.machine_id ? String(row.machine_id) : null;
        return rowStopId === stopId || rowMachineId === String(stop?.machine_id ?? "") || (!rowStopId && !rowMachineId);
      });

      if (!hasLegacyRoutePickup) {
        if (legacyPickupError && !isMissingTable(legacyPickupError, "route_pick_list_items")) console.error("[operator:stop] Failed to verify pending stop pickup", { routeId, stopId, error: legacyPickupError });
        return NextResponse.json(
          {
            error: "Pick this stop's products before opening machine execution.",
            code: "STOP_PICKUP_REQUIRED",
            debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
          },
          { status: 409 },
        );
      }
    }

    if (catalogOnly) {
      const [
        { data: routeBagBalances, error: routeBagBalancesError },
        { data: fillMovements, error: fillMovementsError },
        { data: products, error: productsError },
        manualMachineSalesResult,
      ] = await Promise.all([
        supabase.rpc("snacky_route_bag_balances", { p_route_id: routeId }),
        supabase
          .from("inventory_movements")
          .select("product_id, quantity, related_route_stop_id, reason, from_entity_type, to_entity_type")
          .eq("related_route_id", routeId)
          .in("reason", ["operator_bag_to_machine", "manual_correction"]),
        supabase
          .from("products")
          .select("id, sku, barcode, name, category, brand, image_url, selling_price, current_selling_price_lyd, vms_selling_price_lyd")
          .eq("active", true)
          .order("name"),
        supabase
          .from("route_manual_sales")
          .select("product_id, unit_sale_price_lyd, sale_time, status")
          .eq("machine_id", stop.machine_id)
          .eq("status", "confirmed")
          .order("sale_time", { ascending: false })
          .limit(200),
      ]);

      if (routeBagBalancesError) {
        throw new Error(`Could not load the authoritative route inventory balance: ${errorMessage(routeBagBalancesError)}`);
      }

      let productRows = productsError ? [] : (products ?? []) as ProductOptionRow[];
      if (productsError) {
        if (isMissingColumn(productsError, ["sku", "barcode", "category", "brand", "image_url", "selling_price", "current_selling_price_lyd", "vms_selling_price_lyd"])) {
          const fallbackProducts = await supabase.from("products").select("id, name").eq("active", true).order("name");
          if (fallbackProducts.error) throw fallbackProducts.error;
          productRows = (fallbackProducts.data ?? []) as ProductOptionRow[];
        } else {
          throw productsError;
        }
      }

      const bagBalanceByProduct = new Map<string, number>();
      ((routeBagBalances ?? []) as RouteBagBalanceRow[]).forEach((balance) => {
        const productId = String(balance.product_id ?? "");
        const signedQuantity = Number(balance.signed_quantity ?? 0);
        if (!productId || !Number.isFinite(signedQuantity)) return;
        bagBalanceByProduct.set(productId, (bagBalanceByProduct.get(productId) ?? 0) + signedQuantity);
      });

      const currentStopFilledByProduct = new Map<string, number>();
      const fillMovementRows = fillMovementsError ? [] : (fillMovements ?? []) as MovementRow[];
      fillMovementRows.forEach((movement) => {
        if (movement.related_route_stop_id !== stopId) return;
        const productId = String(movement.product_id ?? "");
        if (!productId) return;
        currentStopFilledByProduct.set(productId, (currentStopFilledByProduct.get(productId) ?? 0) + machineFillDelta(movement));
      });

      const availableByProduct = new Map<string, number>();
      new Set([...bagBalanceByProduct.keys(), ...currentStopFilledByProduct.keys()]).forEach((productId) => {
        availableByProduct.set(productId, Math.max(0, (bagBalanceByProduct.get(productId) ?? 0) + (currentStopFilledByProduct.get(productId) ?? 0)));
      });

      const lastKnownSalePriceByProduct = new Map<string, number>();
      const manualMachineSaleRows = manualMachineSalesResult.error ? [] : (manualMachineSalesResult.data ?? []) as Array<{ product_id?: string | null; unit_sale_price_lyd?: number | string | null }>;
      manualMachineSaleRows.forEach((row) => {
        const productId = String(row.product_id ?? "");
        const price = Number(row.unit_sale_price_lyd ?? 0);
        if (!productId || !Number.isFinite(price) || price <= 0 || lastKnownSalePriceByProduct.has(productId)) return;
        lastKnownSalePriceByProduct.set(productId, price);
      });

      const productOptions = productRows.map((product) => ({
        id: product.id,
        sku: product.sku,
        barcode: product.barcode,
        name: product.name,
        category: product.category,
        brand: product.brand,
        imageUrl: product.image_url,
        availableQty: availableByProduct.get(String(product.id)) ?? 0,
        sourceLabel: null,
        currentSellingPriceLyd: product.current_selling_price_lyd ?? null,
        sellingPrice: product.selling_price ?? null,
        vmsSellingPriceLyd: product.vms_selling_price_lyd ?? null,
        lastKnownSalePriceLyd: lastKnownSalePriceByProduct.get(String(product.id)) ?? null,
      }));

      return NextResponse.json({ productOptions });
    }

    const { data: machine, error: machineError } = await supabase
      .from("machines")
      .select("id, name, machine_code, location:locations(id, name)")
      .eq("id", stop.machine_id)
      .maybeSingle();

    if (machineError) logOptionalStopDataIssue({ step: "load_machine", query: "machines", routeId, stopId, profile, route, stop, error: machineError });
    const machineRow = machineError ? null : machine as MachineRow | null;
    const location = firstRelation(machineRow?.location);
    const locationName = location?.name || "Unknown Location";

    const stopPlanResponse: { data: StopPlanItemRow[] | null; error: DbErrorLike | null } = await supabase
      .from("route_stop_items")
      .select(
        `id,
        slot_code,
        machine_slot_id,
        product_id,
        planned_quantity,
        picked_quantity,
        slot_allocations,
        source,
        created_at,
        product:products(id, name)`
      )
      .eq("route_stop_id", stopId);
    let stopPlanItems = stopPlanResponse.data;
    const stopPlanError = stopPlanResponse.error;

    if (stopPlanError) {
      if (!isMissingTable(stopPlanError, "route_stop_items")) throw stopPlanError;
      const fallback = await supabase
        .from("refill_orders")
        .select(
          `id,
          refill_order_lines(
            id,
            slot_code,
            machine_slot_id,
            product_id,
            final_qty_to_take,
            suggested_qty,
            picked_qty,
            slot_allocations,
            source,
            product:products(id, name)
          )`
        )
        .eq("route_id", routeId)
        .eq("machine_id", stop.machine_id);
      if (fallback.error) throw fallback.error;
      stopPlanItems = ((fallback.data ?? []) as RefillOrderFallbackRow[]).flatMap((order) =>
        (order.refill_order_lines ?? []).map((line) => ({
          id: line.id,
          slot_code: line.slot_code,
          machine_slot_id: line.machine_slot_id,
          product_id: line.product_id,
          planned_quantity: Number(line.final_qty_to_take ?? line.suggested_qty ?? 0),
          picked_quantity: line.picked_qty ?? null,
          slot_allocations: line.slot_allocations ?? [],
          source: line.source ?? (line.machine_slot_id ? "refill_recommendation" : "manual_admin_assignment"),
          created_at: line.created_at ?? null,
          product: line.product,
        })),
      );
    }

    // Get machine slot codes
    const { data: slots, error: slotsError }: { data: SlotRow[] | null; error: DbErrorLike | null } = await supabase
      .from("machine_slots")
      .select("id, slot_code, product_id")
      .eq("machine_id", stop.machine_id);
    if (slotsError) logOptionalStopDataIssue({ step: "load_machine_slots", query: "machine_slots", routeId, stopId, profile, route, stop, error: slotsError });
    const slotRows = slotsError ? [] : (slots ?? []);

    const missingExactLanePlanForProduct = new Set(
      (stopPlanItems ?? [])
        .filter((row) => {
          const allocations = Array.isArray(row.slot_allocations) ? row.slot_allocations : [];
          const hasExactAllocations = allocations.length > 0 && allocations.every((allocation: any) => (
            Boolean(String(allocation?.machine_slot_id ?? "").trim())
            && Boolean(String(allocation?.slot_code ?? "").trim())
          ));
          const hasExactSingleLane = Boolean(
            String(row.machine_slot_id ?? "").trim()
            && String(row.slot_code ?? "").trim()
            && !String(row.slot_code ?? "").includes(",")
          );
          return !hasExactAllocations && !hasExactSingleLane;
        })
        .map((row) => String(row.product_id ?? ""))
        .filter(Boolean),
    );
    const quantityPlanItems = enrichMachineQuantityPlanRows((stopPlanItems ?? []) as StopPlanItemRow[], slotRows);

    const plannedByProduct = new Map<string, PlannedProductLine>();
    quantityPlanItems.forEach((line) => {
      const productId = String(line.product_id ?? "");
      if (!productId) return;
      const product = firstRelation(line.product);
      const slotCode = line.slot_code || "VMS item";
      const assignedQty = Number(line.planned_quantity ?? 0);
      const current = plannedByProduct.get(productId) ?? {
        refillOrderLineId: null,
        routeStopItemId: line.id,
        machineSlotId: line.machine_slot_id,
        slotCodes: new Set<string>(),
        productId,
        productName: product?.name || "Unknown",
        currentQty: 0,
        slotAllocations: [],
        assignedQty: 0,
        pickedForStopQty: null,
        parQty: 0,
        filledQty: 0,
        source: line.source ?? null,
        createdAt: line.created_at ?? null,
      };
      current.slotCodes.add(slotCode);
      current.assignedQty += assignedQty;
      const picked = Number(line.picked_quantity);
      if(line.picked_quantity!==null&&line.picked_quantity!==undefined&&Number.isSafeInteger(picked)&&picked>=0){
        current.pickedForStopQty=(current.pickedForStopQty??0)+picked;
      }
      current.parQty += assignedQty;
      if (Array.isArray(line.slot_allocations) && line.slot_allocations.length > 0) {
        current.slotAllocations.push(...line.slot_allocations.filter((allocation) => allocation && typeof allocation === "object"));
      } else {
        current.slotAllocations.push({
          machine_slot_id: line.machine_slot_id ?? null,
          slot_code: line.slot_code ?? null,
          current_qty: 0,
          final_take_qty: assignedQty,
        });
      }
      if (line.source === "manual_admin_assignment") current.source = "manual_admin_assignment";
      else if (!current.source) current.source = line.source ?? null;
      if (line.created_at) {
        const currentCreatedAt = current.createdAt ? new Date(current.createdAt).getTime() : 0;
        const nextCreatedAt = new Date(line.created_at).getTime();
        if (!current.createdAt || nextCreatedAt >= currentCreatedAt) current.createdAt = line.created_at;
      }
      plannedByProduct.set(productId, current);
    });

    const { data: existingFillLines, error: existingFillLinesError } = await supabase
      .from("route_stop_fill_lines")
      .select("product_id, action_type, actual_qty, reason, notes, assigned_product_id")
      .eq("route_stop_id", stopId);
    if (existingFillLinesError && !isMissingTable(existingFillLinesError, "route_stop_fill_lines")) {
      logOptionalStopDataIssue({ step: "load_existing_fill_lines", query: "route_stop_fill_lines", routeId, stopId, profile, route, stop, error: existingFillLinesError });
    }

    const existingAssignedFillByProduct = new Map<string, { quantity: number; reason?: string | null; notes?: string | null }>();
    const fillLineRows = existingFillLinesError ? [] : (existingFillLines ?? []) as FillLineRow[];
    const existingExtraItems = fillLineRows
      .filter((line) => line.action_type === "extra_product" && line.product_id)
      .map((line) => ({
        productId: line.product_id,
        quantity: Number(line.actual_qty ?? 0),
        reason: line.reason ?? "Customer demand",
        notes: line.notes ?? "",
      }));
    fillLineRows.forEach((line) => {
      if (line.action_type !== "assigned_fill") return;
      const productId = String(line.product_id ?? line.assigned_product_id ?? "");
      if (!productId) return;
      const current = existingAssignedFillByProduct.get(productId);
      existingAssignedFillByProduct.set(productId, {
        quantity: (current?.quantity ?? 0) + Number(line.actual_qty ?? 0),
        reason: line.reason ?? current?.reason ?? null,
        notes: line.notes ?? current?.notes ?? null,
      });
    });

    const lineItems: RefillLineItem[] = Array.from(plannedByProduct.values()).map((line) => {
      const existingFill = existingAssignedFillByProduct.get(String(line.productId));
      const sourceLabel = line.source === "manual_admin_assignment" && route?.started_at && line.createdAt && new Date(line.createdAt).getTime() > new Date(route.started_at).getTime() ? "New added item" : null;
      return ({
      refillOrderLineId: line.refillOrderLineId,
      routeStopItemId: line.routeStopItemId,
      machineSlotId: line.machineSlotId,
      slotCode: Array.from(line.slotCodes).join(", "),
      productId: line.productId,
      productName: line.productName,
      currentQty: line.currentQty,
      slotAllocations: line.slotAllocations,
      assignedQty: line.assignedQty,
      pickedForStopQty: line.pickedForStopQty,
      parQty: line.parQty,
      filledQty: existingFill ? existingFill.quantity : null,
      reason: existingFill?.reason ?? null,
      notes: existingFill?.notes ?? null,
      sourceLabel,
      hasExactLanePlan: !missingExactLanePlanForProduct.has(String(line.productId)),
      createdAt: line.createdAt ?? null,
    });
    });

    const [
      { data: routeBagBalances, error: routeBagBalancesError },
      { data: fillMovements, error: fillMovementsError },
      { data: products, error: productsError },
      { data: refillHistory, error: refillHistoryError },
      latestStockResult,
      recentSalesResult,
      adjustmentsResult,
      manualSalesResult,
      manualMachineSalesResult,
      machineIssuesResult,
    ] = await Promise.all([
      supabase.rpc("snacky_route_bag_balances", { p_route_id: routeId }),
      supabase
        .from("inventory_movements")
        .select("product_id, quantity, related_route_stop_id, reason, from_entity_type, to_entity_type")
        .eq("related_route_id", routeId)
        .in("reason", ["operator_bag_to_machine", "manual_correction"]),
      supabase
        .from("products")
        .select("id, sku, barcode, name, category, brand, image_url, selling_price, current_selling_price_lyd, vms_selling_price_lyd")
        .eq("active", true)
        .order("name"),
      supabase
        .from("machine_refill_history")
        .select("machine_photo_url, machine_photo_path")
        .eq("legacy_refill_id", `route_stop:${stopId}`)
        .maybeSingle(),
      operationalReadClient
        .from("latest_vms_stock_by_slot")
        .select("product_id, import_batch_id, slot_code, vms_product_id, vms_product_name, current_qty, capacity, captured_at")
        .eq("machine_id", stop.machine_id)
        .limit(500),
      supabase
        .from("vms_sales_snapshots")
        .select("product_id")
        .eq("machine_id", stop.machine_id)
        .not("product_id", "is", null)
        .order("period_end", { ascending: false })
        .limit(500),
      supabase
        .from("inventory_adjustments")
        .select("id, adjustment_type, product_id, product_name, quantity, reason, notes, photo_url, status, created_at, product:products(id, sku, barcode, name, category, brand, image_url)")
        .eq("route_stop_id", stopId)
        .neq("status", "cancelled")
        .order("created_at", { ascending: false }),
      supabase
        .from("route_manual_sales")
        .select("id, route_id, route_stop_id, machine_id, location_id, operator_id, product_id, product_name, quantity, unit_sale_price_lyd, total_amount_lyd, payment_method, notes, sale_time, status, client_submission_id, inventory_movement_id, cash_collection_id, cancellation_reason, cancelled_at, cancelled_by_user_id")
        .eq("route_stop_id", stopId)
        .order("sale_time", { ascending: false })
        .limit(200),
      supabase
        .from("route_manual_sales")
        .select("product_id, unit_sale_price_lyd, sale_time, status")
        .eq("machine_id", stop.machine_id)
        .eq("status", "confirmed")
        .order("sale_time", { ascending: false })
        .limit(200),
      operationalReadClient
        .from("issues")
        .select("id, issue_type, priority, status, description, created_at")
        .eq("machine_id", stop.machine_id)
        .is("archived_at", null)
        .eq("is_practice", false)
        .order("created_at", { ascending: false })
        .limit(20),
    ]);
    if (routeBagBalancesError) {
      throw new Error(`Could not load the authoritative route inventory balance: ${errorMessage(routeBagBalancesError)}`);
    }
    if (fillMovementsError) logOptionalStopDataIssue({ step: "load_fill_movements", query: "inventory_movements", routeId, stopId, profile, route, stop, error: fillMovementsError });
    let productRows = productsError ? [] : (products ?? []) as ProductOptionRow[];
    if (productsError) {
      if (isMissingColumn(productsError, ["sku", "barcode", "category", "brand", "image_url", "selling_price", "current_selling_price_lyd", "vms_selling_price_lyd"])) {
        const fallbackProducts = await supabase.from("products").select("id, name").eq("active", true).order("name");
        if (fallbackProducts.error) {
          logOptionalStopDataIssue({ step: "load_products_fallback", query: "products", routeId, stopId, profile, route, stop, error: fallbackProducts.error });
        } else {
          productRows = (fallbackProducts.data ?? []) as ProductOptionRow[];
        }
      } else {
        logOptionalStopDataIssue({ step: "load_products", query: "products", routeId, stopId, profile, route, stop, error: productsError });
      }
    }
    const refillHistoryRow = refillHistoryError ? null : refillHistory;
    const banknoteAdmin = getSupabaseAdminClient();
    const banknoteResult = banknoteAdmin ? await banknoteAdmin.from("route_stop_banknote_topups").select("notes_added,source").eq("route_stop_id",stopId).eq("route_id",routeId).eq("machine_id",stop.machine_id).maybeSingle() : null;
    const banknoteTopup = banknoteResult?.error ? null : readBanknoteTopup(banknoteResult?.data);
    const banknoteTopupUnavailable = !banknoteResult || Boolean(banknoteResult.error) || Boolean(banknoteResult.data && !banknoteTopup);
    if (refillHistoryError) logOptionalStopDataIssue({ step: "load_refill_history", query: "machine_refill_history", routeId, stopId, profile, route, stop, error: refillHistoryError });
    if (latestStockResult.error && !isMissingTable(latestStockResult.error, "latest_vms_stock_by_slot")) {
      console.warn("[operator:stop-data] Could not load latest VMS stock products for picker priority", { routeId, stopId, error: latestStockResult.error });
    }
    if (recentSalesResult.error && !isMissingTable(recentSalesResult.error, "vms_sales_snapshots")) {
      console.warn("[operator:stop-data] Could not load recent machine sales products for picker priority", { routeId, stopId, error: recentSalesResult.error });
    }
    if (adjustmentsResult.error && !isMissingTable(adjustmentsResult.error, "inventory_adjustments")) {
      logOptionalStopDataIssue({ step: "load_inventory_adjustments", query: "inventory_adjustments", routeId, stopId, profile, route, stop, error: adjustmentsResult.error });
    }
    if (manualSalesResult.error && !isMissingTable(manualSalesResult.error, "route_manual_sales")) {
      logOptionalStopDataIssue({ step: "load_manual_route_sales", query: "route_manual_sales", routeId, stopId, profile, route, stop, error: manualSalesResult.error });
    }
    if (manualMachineSalesResult.error && !isMissingTable(manualMachineSalesResult.error, "route_manual_sales")) {
      logOptionalStopDataIssue({ step: "load_manual_machine_sales", query: "route_manual_sales", routeId, stopId, profile, route, stop, error: manualMachineSalesResult.error });
    }
    if (machineIssuesResult.error) {
      logOptionalStopDataIssue({ step: "load_machine_issues", query: "issues", routeId, stopId, profile, route, stop, error: machineIssuesResult.error });
    }
    const machineIssues = (machineIssuesResult.error ? [] : (machineIssuesResult.data ?? []) as MachineIssueRow[])
      .filter((issue) => !["resolved", "closed"].includes(String(issue.status ?? "")))
      .map((issue) => ({
        id: issue.id,
        issueType: issue.issue_type ?? "machine_issue",
        priority: issue.priority ?? "normal",
        status: issue.status ?? "open",
        description: issue.description ?? "",
        createdAt: issue.created_at ?? null,
      }));

    const storageStockClient = getSupabaseAdminClient() ?? supabase;
    const { data: machineStorageStockRows, error: machineStorageStockError } = await storageStockClient
      .from("machine_storage_stock")
      .select("id, machine_id, location_id, product_id, product_name, quantity, notes, updated_at, created_at")
      .eq("machine_id", stop.machine_id)
      .order("updated_at", { ascending: false })
      .limit(200);
    if (machineStorageStockError && !isMissingTable(machineStorageStockError, "machine_storage_stock")) {
      logOptionalStopDataIssue({ step: "load_machine_storage_stock", query: "machine_storage_stock", routeId, stopId, profile, route, stop, error: machineStorageStockError });
    }
    const filledByProduct = new Map<string, number>();
    const currentStopFilledByProduct = new Map<string, number>();
    const fillMovementRows = fillMovementsError ? [] : (fillMovements ?? []) as MovementRow[];
    fillMovementRows.forEach((movement) => {
      const productId = String(movement.product_id);
      const qty = machineFillDelta(movement);
      filledByProduct.set(productId, (filledByProduct.get(productId) ?? 0) + qty);
      if (movement.related_route_stop_id === stopId) currentStopFilledByProduct.set(productId, (currentStopFilledByProduct.get(productId) ?? 0) + qty);
    });

    const bagBalanceByProduct = new Map<string, number>();
    ((routeBagBalances ?? []) as RouteBagBalanceRow[]).forEach((balance) => {
      const productId = String(balance.product_id ?? "");
      const signedQuantity = Number(balance.signed_quantity ?? 0);
      if (!productId || !Number.isFinite(signedQuantity)) return;
      bagBalanceByProduct.set(productId, (bagBalanceByProduct.get(productId) ?? 0) + signedQuantity);
    });

    const availableByProduct = new Map<string, number>();
    new Set([...bagBalanceByProduct.keys(), ...currentStopFilledByProduct.keys()]).forEach((productId) => {
      availableByProduct.set(productId, Math.max(0, (bagBalanceByProduct.get(productId) ?? 0) + (currentStopFilledByProduct.get(productId) ?? 0)));
    });

    const activeLineItems = lineItems.filter((item) => item.assignedQty > 0 || Number(item.pickedForStopQty ?? 0) > 0);
    const latestMachineStockRows = latestStockResult.error ? [] : (latestStockResult.data ?? []) as MachineProductSignalRow[];
    const activeImportBatchId = latestMachineStockRows
      .map((row) => String(row.import_batch_id ?? "").trim())
      .find(Boolean) ?? "";
    let latestMachinePriceRows: MachineVmsPriceRow[] = [];
    if (activeImportBatchId) {
      const { data: machinePriceRows, error: machinePriceError } = await operationalReadClient
        .from("vms_stock_snapshots")
        .select("product_id, slot_code, vms_selling_price_lyd, product_image_url")
        .eq("import_batch_id", activeImportBatchId)
        .eq("machine_id", stop.machine_id)
        .eq("source_provider", "xy")
        .limit(500);
      if (machinePriceError && !isMissingTable(machinePriceError, "vms_stock_snapshots")) {
        console.warn("[operator:stop-data] Could not load machine-specific XY prices", { routeId, stopId, error: machinePriceError });
      } else {
        latestMachinePriceRows = (machinePriceRows ?? []) as MachineVmsPriceRow[];
      }
    }

    const latestMachineRowsByProduct = new Map<string, MachineVmsPriceRow[]>();
    latestMachinePriceRows.forEach((row) => {
      const productId = String(row.product_id ?? "").trim();
      if (!productId) return;
      const current = latestMachineRowsByProduct.get(productId) ?? [];
      current.push(row);
      latestMachineRowsByProduct.set(productId, current);
    });

    activeLineItems.forEach((item) => {
      item.availableQty = availableByProduct.get(String(item.productId)) ?? 0;

      const machineRows = latestMachineRowsByProduct.get(String(item.productId)) ?? [];
      const requestedSlotCodes = new Set(
        [
          ...item.slotAllocations.map((allocation) => String(allocation.slot_code ?? "").trim()),
          ...String(item.slotCode ?? "").split(",").map((slotCode) => slotCode.trim()),
        ].filter((slotCode) => slotCode && slotCode !== "VMS item"),
      );
      const exactRows = requestedSlotCodes.size
        ? machineRows.filter((row) => requestedSlotCodes.has(String(row.slot_code ?? "").trim()))
        : machineRows;
      const priceRows = exactRows.length ? exactRows : machineRows;
      const slotPrices = priceRows
        .map((row) => ({
          slotCode: String(row.slot_code ?? "").trim() || item.slotCode,
          priceLyd: Number(row.vms_selling_price_lyd ?? 0),
        }))
        .filter((row) => Number.isFinite(row.priceLyd) && row.priceLyd > 0);
      const uniqueSlotPrices = Array.from(
        new Map(slotPrices.map((row) => [`${row.slotCode}:${row.priceLyd}`, row])).values(),
      );
      const distinctPrices = Array.from(new Set(uniqueSlotPrices.map((row) => row.priceLyd)));

      item.vmsSlotPrices = uniqueSlotPrices;
      item.vmsSalePriceLyd = distinctPrices.length === 1 ? distinctPrices[0] : null;
    });

    const manualMachineSaleRows = manualMachineSalesResult.error ? [] : (manualMachineSalesResult.data ?? []) as Array<{ product_id?: string | null; unit_sale_price_lyd?: number | string | null; sale_time?: string | null; status?: string | null }>;
    const lastKnownSalePriceByProduct = new Map<string, number>();
    manualMachineSaleRows.forEach((row) => {
      const productId = String(row.product_id ?? "");
      const price = Number(row.unit_sale_price_lyd ?? 0);
      if (!productId || !Number.isFinite(price) || price <= 0 || lastKnownSalePriceByProduct.has(productId)) return;
      lastKnownSalePriceByProduct.set(productId, price);
    });

    const productPriority = new Map<string, { rank: number; label: string }>();
    const markProductPriority = (productId: unknown, rank: number, label: string) => {
      const key = String(productId ?? "");
      if (!key) return;
      const existing = productPriority.get(key);
      if (!existing || rank < existing.rank) productPriority.set(key, { rank, label });
    };

    slotRows.forEach((slot) => markProductPriority(slot.product_id, 1, "Machine products"));
    activeLineItems.forEach((item) => markProductPriority(item.productId, 2, "Route pickup list"));
    latestMachineStockRows.forEach((row) => markProductPriority(row.product_id, 3, "Latest VMS stock"));
    ((recentSalesResult.data ?? []) as MachineProductSignalRow[]).forEach((row) => markProductPriority(row.product_id, 4, "Known machine product"));

    const manualSaleProductPriority = new Map<string, { rank: number; label: string }>();
    const markManualSalePriority = (productId: unknown, rank: number, label: string) => {
      const key = String(productId ?? "");
      if (!key) return;
      const existing = manualSaleProductPriority.get(key);
      if (!existing || rank < existing.rank) manualSaleProductPriority.set(key, { rank, label });
    };

    bagBalanceByProduct.forEach((quantity, productId) => {
      if (quantity > 0) markManualSalePriority(productId, 1, "Picked up for this route");
    });
    activeLineItems.forEach((item) => markManualSalePriority(item.productId, 2, "Assigned to this machine"));
    slotRows.forEach((slot) => markManualSalePriority(slot.product_id, 2, "Assigned to this machine"));
    latestMachineStockRows.forEach((row) => markManualSalePriority(row.product_id, 3, "Latest VMS stock"));
    ((recentSalesResult.data ?? []) as MachineProductSignalRow[]).forEach((row) => markManualSalePriority(row.product_id, 4, "Known machine product"));

    const refillItems = activeLineItems;
    const productOptions = productRows.map((product) => ({
      id: product.id,
      sku: product.sku,
      barcode: product.barcode,
      name: product.name,
      category: product.category,
      brand: product.brand,
      imageUrl: product.image_url,
      availableQty: availableByProduct.get(String(product.id)) ?? 0,
      sourceLabel: productPriority.get(String(product.id))?.label ?? null,
      currentSellingPriceLyd: product.current_selling_price_lyd ?? null,
      sellingPrice: product.selling_price ?? null,
      vmsSellingPriceLyd: product.vms_selling_price_lyd ?? null,
      lastKnownSalePriceLyd: lastKnownSalePriceByProduct.get(String(product.id)) ?? null,
    }));
    const productOptionById = new Map(productOptions.map((product) => [product.id, product]));
    const plannedBySlot = new Map<string, { productId: string; productName: string }>();
    activeLineItems.forEach((item) => {
      const allocationCodes = item.slotAllocations
        .map((allocation) => String(allocation.slot_code ?? "").trim())
        .filter(Boolean);
      const fallbackCodes = String(item.slotCode ?? "")
        .split(",")
        .map((slotCode) => slotCode.trim())
        .filter((slotCode) => slotCode && slotCode !== "VMS item");
      new Set([...allocationCodes, ...fallbackCodes]).forEach((slotCode) => {
        plannedBySlot.set(slotCode, { productId: String(item.productId), productName: item.productName });
      });
    });

    const latestPriceBySlot = new Map<string, number>();
    const latestImageBySlot = new Map<string, string>();
    latestMachinePriceRows.forEach((row) => {
      const slotCode = String(row.slot_code ?? "").trim();
      const price = Number(row.vms_selling_price_lyd ?? 0);
      const imageUrl = String(row.product_image_url ?? "").trim();
      if (slotCode && Number.isFinite(price) && price > 0 && !latestPriceBySlot.has(slotCode)) latestPriceBySlot.set(slotCode, price);
      if (slotCode && imageUrl && !latestImageBySlot.has(slotCode)) latestImageBySlot.set(slotCode, imageUrl);
    });

    // Physical layout overrides are machine-specific and reversible. Some XY
    // imports retain removed/nonphysical channel codes; do not display them as
    // fillable selections just because historical stock rows still exist.
    const { data: hiddenSlotRows, error: hiddenSlotError } = await operationalReadClient
      .from("xy_hidden_machine_selections")
      .select("slot_code,reason,updated_at")
      .eq("machine_id", stop.machine_id);
    if (hiddenSlotError) console.warn("[operator:stop] Cannot verify physical slot visibility", hiddenSlotError);
    const hiddenSelections = hiddenSlotError ? [] : (hiddenSlotRows ?? []);
    const hiddenSlotCodes = new Set(hiddenSelections.map((row: any) => String(row.slot_code ?? "").trim()));

    const machineLayout = latestMachineStockRows
      .filter((row) => !hiddenSlotCodes.has(String(row.slot_code ?? "").trim()))
      .map((row) => {
        const slotCode = String(row.slot_code ?? "").trim();
        const productId = String(row.product_id ?? "").trim();
        const product = productOptionById.get(productId);
        const planned = plannedBySlot.get(slotCode) ?? null;
        // A catalog price is not evidence of this particular lane’s programmed price.
        const priceLyd = latestPriceBySlot.get(slotCode) ?? null;
        return {
          slotCode,
          productId: productId || null,
          productName: product?.name ?? (String(row.vms_product_name ?? "").trim() || "Empty"),
          vmsProductId: String(row.vms_product_id ?? "").trim() || null,
          vmsProductName: String(row.vms_product_name ?? "").trim() || null,
          imageUrl: product?.imageUrl ?? latestImageBySlot.get(slotCode) ?? null,
          currentQty: Math.max(0, Number(row.current_qty ?? 0) || 0),
          capacity: Math.max(0, Number(row.capacity ?? 0) || 0),
          priceLyd,
          capturedAt: row.captured_at ?? null,
          plannedProductId: planned?.productId ?? null,
          plannedProductName: planned?.productName ?? null,
          mismatch: Boolean(planned?.productId && productId && planned.productId !== productId),
        };
      })
      .filter((row) => row.slotCode)
      .sort((a, b) => a.slotCode.localeCompare(b.slotCode, undefined, { numeric: true, sensitivity: "base" }));

    const machineProductOptions = Array.from(productPriority.entries())
      .sort((a, b) => a[1].rank - b[1].rank || (productOptionById.get(a[0])?.name ?? "").localeCompare(productOptionById.get(b[0])?.name ?? ""))
      .map(([productId]) => productOptionById.get(productId))
      .filter((product): product is (typeof productOptions)[number] => Boolean(product));
    const manualSaleProductOptions = Array.from(manualSaleProductPriority.entries())
      .sort((a, b) => a[1].rank - b[1].rank || (productOptionById.get(a[0])?.name ?? "").localeCompare(productOptionById.get(b[0])?.name ?? ""))
      .map(([productId]) => productOptionById.get(productId))
      .filter((product): product is (typeof productOptions)[number] => Boolean(product));

    const machineStorageProductPriority = new Map<string, { rank: number; label: string }>();
    const markMachineStoragePriority = (productId: unknown, rank: number, label: string) => {
      const key = String(productId ?? "");
      if (!key) return;
      const existing = machineStorageProductPriority.get(key);
      if (!existing || rank < existing.rank) machineStorageProductPriority.set(key, { rank, label });
    };

    bagBalanceByProduct.forEach((quantity, productId) => {
      if (quantity > 0) markMachineStoragePriority(productId, 1, "In operator bag");
    });
    activeLineItems.forEach((item) => markMachineStoragePriority(item.productId, 2, "Picked up for this route"));
    slotRows.forEach((slot) => markMachineStoragePriority(slot.product_id, 3, "Assigned to this machine/stop"));
    const machineStorageProductOptions = Array.from(machineStorageProductPriority.entries())
      .sort((a, b) => a[1].rank - b[1].rank || (productOptionById.get(a[0])?.name ?? "").localeCompare(productOptionById.get(b[0])?.name ?? ""))
      .map(([productId]) => productOptionById.get(productId))
      .filter((product): product is (typeof productOptions)[number] => Boolean(product));

    const initialProductIds = new Set<string>([
      ...productPriority.keys(),
      ...manualSaleProductPriority.keys(),
      ...machineStorageProductPriority.keys(),
      ...existingExtraItems.map((item) => String(item.productId ?? "")).filter(Boolean),
    ]);
    const initialProductOptions = productOptions.filter((product) => initialProductIds.has(String(product.id)));
    const manualSales = (manualSalesResult.error ? [] : ((manualSalesResult.data ?? []) as RouteManualSaleRow[])).map((sale) => normalizeRouteManualSale(sale));
    const adjustmentRows = adjustmentsResult.error ? [] : (adjustmentsResult.data ?? []) as AdjustmentRow[];
    const adjustments = adjustmentRows.map((adjustment) => {
      const product = firstRelation(adjustment.product);
      return {
        id: adjustment.id,
        adjustmentType: adjustment.adjustment_type ?? "damaged",
        productId: adjustment.product_id ?? product?.id ?? null,
        productName: adjustment.product_name ?? product?.name ?? "Unknown product",
        quantity: movementQuantity(adjustment.quantity),
        reason: adjustment.reason ?? "",
        notes: adjustment.notes ?? "",
        photoUrl: adjustment.photo_url ?? null,
        status: adjustment.status ?? "confirmed",
        createdAt: adjustment.created_at ?? null,
      };
    });

    const { data: queuedXyChanges, error: queuedXyError } = await operationalReadClient
      .from("xy_pending_slot_changes")
      .select("id,slot_code,target_product_id,target_stock_qty,status,last_error,verified_at,created_at")
      .eq("route_stop_id", stopId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (queuedXyError && queuedXyError.code !== "42P01" && queuedXyError.code !== "PGRST205") {
      console.warn("[operator:stop-data] Could not load queued XY changes", { routeId, stopId, error: queuedXyError });
    }

    return NextResponse.json({
      stopId,
      routeId,
      machineId: stop.machine_id,
      machineName: formatMachineDisplayName(machineRow ?? null, { includeArea: true }),
      machineCode: machine?.machine_code ?? "-",
      location: locationName,
      stopStatus: stop.status,
      arrivedAt: stop.arrived_at ?? null,
      routeStatus: route.status,
      refillItems,
      machineLayout,
      hiddenSelections,
      extraItems: existingExtraItems,
      productOptions: initialProductOptions,
      productCatalogDeferred: initialProductOptions.length < productOptions.length,
      machineProductOptions,
      machineStorageProductOptions,
      manualSaleProductOptions,
      manualSales,
      manualSalesLoadError: Boolean(manualSalesResult.error),
      machineStorageStock: machineStorageStockRows ?? [],
      adjustments,
      machineIssues,
      queuedXyChanges: queuedXyError ? [] : queuedXyChanges ?? [],
      hasCompletionPhoto: Boolean(refillHistoryRow?.machine_photo_url || refillHistoryRow?.machine_photo_path),
      banknoteTopup,
      banknoteTopupUnavailable,
      debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
    });
  } catch (error) {
    console.error("[operator:stop-data] Error fetching stop data", {
      route_id: routeId,
      stop_id: stopId,
      user_id: profile?.id ?? null,
      user_roles: profile?.roles ?? [],
      route_status: route?.status ?? null,
      route_operator_id: route?.operator_id ?? null,
      stop_status: stop?.status ?? null,
      stop_route_id: stop?.route_id ?? null,
      machine_id: stop?.machine_id ?? null,
      error_message: errorMessage(error),
      error_stack: error instanceof Error ? error.stack : null,
      error,
    });
    return NextResponse.json(
      {
        error: "Could not load this stop. Please refresh or return to route.",
        details: process.env.NODE_ENV === "development" ? errorMessage(error) : undefined,
        debug: buildDebugDetails({ profile, routeId, stopId, route, stop }),
      },
      { status: 500 }
    );
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; stopId: string }> },
) {
  const { id: routeId, stopId } = await params;
  if (!isRouteScopeId(routeId) || !isRouteScopeId(stopId)) {
    return NextResponse.json({ success: false, code: "INVALID_ROUTE_SCOPE", error: "Invalid route or stop id." }, { status: 400, headers: jsonHeaders() });
  }
  const requestTimestamp = new Date().toISOString();
  const userAgent = request.headers.get("user-agent") ?? "";
  const contentType = request.headers.get("content-type") ?? "";
  const accessToken = await getAuthAccessToken();
  const profile = await getCurrentProfile();
  const effectivePermissions = profile ? getEffectivePermissions(profile) : [];

  let payload: CompleteStopPayload | null = null;
  let payloadText = "";
  let statusCode = 500;
  const baseLog = {
    route_id: routeId,
    route_stop_id: stopId,
    user_id: profile?.id ?? null,
    user_roles: profile?.roles ?? [],
    effective_permissions: effectivePermissions,
    session_valid: Boolean(accessToken && profile),
    request_timestamp: requestTimestamp,
    request_content_type: contentType || null,
    user_agent: userAgent,
  };

  try {
    if (!accessToken || !profile) {
      statusCode = 401;
      console.warn("[operator:complete-stop-api] Session missing", baseLog);
      return NextResponse.json(
        { success: false, code: "SESSION_EXPIRED", error: "Session expired. Your refill draft is saved. Please sign in again and retry." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }

    if (!contentType.toLowerCase().includes("application/json")) {
      payloadText = await request.text().catch(() => "");
      statusCode = 415;
      console.warn("[operator:complete-stop-api] Non-JSON request", {
        ...baseLog,
        payload_size: payloadByteSize(payloadText, request.headers.get("content-length")),
        response_status_code: statusCode,
        response_content_type: "application/json",
        response_body_text: payloadText.slice(0, 1000),
      });
      return NextResponse.json(
        { success: false, code: "INVALID_CONTENT_TYPE", error: "Invalid refill payload. Please refresh the page and retry." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }

    payloadText = await request.text();
    try {
      payload = JSON.parse(payloadText) as CompleteStopPayload;
    } catch (error) {
      statusCode = 400;
      console.warn("[operator:complete-stop-api] Invalid JSON payload", {
        ...baseLog,
        payload_size: payloadByteSize(payloadText, request.headers.get("content-length")),
        response_status_code: statusCode,
        response_content_type: "application/json",
        response_body_text: payloadText.slice(0, 1000),
        error_message: errorMessage(error),
      });
      return NextResponse.json(
        { success: false, code: "INVALID_JSON", error: "Invalid refill payload. Your draft is saved; refresh and retry." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }

    const suppliedBanknoteTopup = payload.banknoteTopup === undefined ? undefined : parseBanknoteTopup(payload.banknoteTopup);
    if (suppliedBanknoteTopup === null) return NextResponse.json({success:false,code:"INVALID_BANKNOTE_TOPUP",error:"Enter 0–30 one-dinar notes and confirm the source for a positive amount."},{status:400,headers:jsonHeaders()});
    const machineId = String(payload.machineId ?? "").trim();
    if (!isUuid(machineId)) {
      statusCode = 400;
      return NextResponse.json(
        { success: false, code: "INVALID_MACHINE_ID", error: "Invalid machine id." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }
    const filledItems: CompleteStopArgs["filledItems"] = Array.isArray(payload.filledItems) ? payload.filledItems : [];
    const extraItems: NonNullable<CompleteStopArgs["extraItems"]> = Array.isArray(payload.extraItems) ? payload.extraItems : [];
    const missingProducts: NonNullable<CompleteStopArgs["missingProducts"]> = Array.isArray(payload.missingProducts) ? payload.missingProducts : [];
    const clientSubmissionId = String(payload.clientSubmissionId ?? "").trim() || null;
    const issuePriority = payload.issue?.priority ? String(payload.issue.priority) : "";
    const issue: CompleteStopArgs["issue"] = payload.issue && typeof payload.issue === "object"
      ? {
          issueType: String(payload.issue.issueType ?? ""),
          priority: issuePriority === "critical" || issuePriority === "high" || issuePriority === "normal" || issuePriority === "low" ? issuePriority : "normal",
          description: String(payload.issue.description ?? ""),
        }
      : undefined;

    console.info("[operator:complete-stop-api] Request received", {
      ...baseLog,
      machine_id: machineId || null,
      client_submission_id: clientSubmissionId,
      payload_size: payloadByteSize(payloadText, request.headers.get("content-length")),
      refill_line_count: filledItems.length,
      extra_item_count: extraItems.length,
      missing_product_count: missingProducts.length,
    });

    if (!machineId) {
      statusCode = 400;
      return NextResponse.json(
        { success: false, code: "MISSING_MACHINE_ID", error: "Missing route, stop, or machine. Return to the route and open this stop again." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }

    const protectedClient = getSupabaseAdminClient();
    if (!protectedClient) {
      statusCode = 500;
      return NextResponse.json(
        { success: false, code: "SMART_ROUTE_GUARD_UNAVAILABLE", error: "Protected Smart Route validation is unavailable." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }

    const { data: smartRows, error: smartRowsError } = await protectedClient
      .from("route_stop_items")
      .select("product_id, source, slot_allocations")
      .eq("route_stop_id", stopId)
      .eq("source", "smart_ai_plan");
    if (smartRowsError) {
      statusCode = 500;
      return NextResponse.json(
        { success: false, code: "SMART_ROUTE_PLAN_CHECK_FAILED", error: "Could not verify the Smart Route lane plan." },
        { status: statusCode, headers: jsonHeaders() },
      );
    }

    const smartSwapRequirements = (smartRows ?? []).flatMap((row: any) => {
      const targetProductId = String(row.product_id ?? "");
      const allocations = Array.isArray(row.slot_allocations) ? row.slot_allocations : [];
      return allocations
        .filter((allocation: any) => (
          allocation?.substituted === true
          && String(allocation?.transition_mode ?? "") === "replace_now"
          && String(allocation?.from_product_id ?? "").trim()
          && Number(allocation?.return_current_qty ?? 0) > 0
          && String(allocation?.slot_code ?? "").trim()
        ))
        .map((allocation: any) => ({
          targetProductId,
          machineSlotId: String(allocation.machine_slot_id ?? "").trim() || null,
          slotCode: String(allocation.slot_code ?? "").trim(),
          fromProductId: String(allocation.from_product_id ?? "").trim(),
          returnQty: Math.max(0, Math.floor(Number(allocation.return_current_qty ?? 0))),
        }));
    });

    if (smartSwapRequirements.length) {
      const [{ data: smartReturns, error: smartReturnsError }, { data: xyEvents, error: xyEventsError }, { data: queuedXyChanges, error: queuedXyError }] = await Promise.all([
        protectedClient
          .from("inventory_adjustments")
          .select("product_id, quantity, reason, notes, status")
          .eq("route_stop_id", stopId)
          .eq("adjustment_type", "returned_from_machine")
          .eq("reason", "Product replaced")
          .eq("status", "confirmed"),
        protectedClient
          .from("system_activity_logs")
          .select("action, metadata, created_at")
          .eq("action", "xy_slot_product_change")
          .contains("metadata", { route_id: routeId, route_stop_id: stopId })
          .order("created_at", { ascending: true }),
        protectedClient
          .from("xy_pending_slot_changes")
          .select("slot_code,target_product_id,target_stock_qty,physical_change_confirmed,lane_disabled_confirmed,status")
          .eq("route_stop_id", stopId)
          .in("status", ["pending", "verified"]),
      ]);

      if (smartReturnsError || xyEventsError || queuedXyError) {
        statusCode = 500;
        return NextResponse.json(
          { success: false, code: "SMART_ROUTE_EXECUTION_CHECK_FAILED", error: "Could not verify Smart Route return/XY evidence." },
          { status: statusCode, headers: jsonHeaders() },
        );
      }

      for (const requirement of smartSwapRequirements) {
        const targetLine = filledItems.find((item: any) => String(item?.productId ?? "") === requirement.targetProductId);
        const laneActual = (Array.isArray((targetLine as any)?.slotQuantities) ? (targetLine as any).slotQuantities : [])
          .find((slot: any) => (
            (requirement.machineSlotId && String(slot?.machineSlotId ?? "") === requirement.machineSlotId)
            || String(slot?.slotCode ?? "") === requirement.slotCode
          ));
        const actualQty = Math.max(0, Math.floor(Number(laneActual?.quantity ?? 0)));
        if (actualQty <= 0) continue;

        const returnedQty = (smartReturns ?? [])
          .filter((row: any) => (
            String(row.product_id ?? "") === requirement.fromProductId
            && String(row.notes ?? "").startsWith("Smart Route product swap")
            && String(row.notes ?? "").includes(`lane ${requirement.slotCode}`)
          ))
          .reduce((sum: number, row: any) => sum + Math.max(0, Number(row.quantity ?? 0)), 0);

        if (returnedQty < requirement.returnQty) {
          statusCode = 409;
          return NextResponse.json(
            {
              success: false,
              code: "SMART_ROUTE_RETURN_REQUIRED",
              error: `Lane ${requirement.slotCode} cannot be completed until the ${requirement.returnQty} old units are recorded as returned.`,
            },
            { status: statusCode, headers: jsonHeaders() },
          );
        }

        const xyVerified = (xyEvents ?? []).some((event: any) => (
          String(event?.metadata?.slot_code ?? "") === requirement.slotCode
          && String(event?.metadata?.selected_product_id ?? "") === requirement.targetProductId
          && event?.metadata?.smart_route_swap === true
        ));

        const queuedWithPhysicalSafety = (queuedXyChanges ?? []).some((row: any) => (
          String(row.slot_code ?? "") === requirement.slotCode
          && String(row.target_product_id ?? "") === requirement.targetProductId
          && Number(row.target_stock_qty ?? -1) === actualQty
          && row.physical_change_confirmed === true
          && row.lane_disabled_confirmed === true
          && ["pending", "verified"].includes(String(row.status ?? ""))
        ));

        if (!xyVerified && !queuedWithPhysicalSafety) {
          statusCode = 409;
          return NextResponse.json(
            {
              success: false,
              code: "SMART_ROUTE_XY_CHANGE_REQUIRED",
              error: `Lane ${requirement.slotCode} requires a verified XY change or an operator-confirmed queued change with vending disabled.`,
            },
            { status: statusCode, headers: jsonHeaders() },
          );
        }
      }
    }

    // Pilot-only cash gate: check before any inventory or stop-completion
    // side effects. The database trigger also enforces this atomically.
    const cashAdmin = getSupabaseAdminClient();
    if (cashAdmin) {
      const pilot = await cashAdmin.from("cash_refill_policy")
        .select("enabled,pilot_machine_ids").eq("id",1).maybeSingle();
      if (pilot.error) {
        return NextResponse.json({ success:false, code:"CASH_POLICY_UNAVAILABLE",
          error:"Could not verify cash policy. Please retry." }, { status:503, headers:jsonHeaders() });
      }
      const pilotMachines = Array.isArray(pilot.data?.pilot_machine_ids) ? pilot.data.pilot_machine_ids : [];
      if (pilot.data?.enabled && pilotMachines.length > 0 && pilotMachines.includes(machineId)) {
        const cashRow = await cashAdmin.from("route_stop_cash_receipts")
          .select("state").eq("route_stop_id",stopId).eq("route_id",routeId).eq("machine_id",machineId).maybeSingle();
        if (cashRow.error) {
          return NextResponse.json({ success:false, code:"CASH_STATUS_UNAVAILABLE",
            error:"Could not verify the cash collection for this stop." }, { status:503, headers:jsonHeaders() });
        }
        if (!["collected","exception"].includes(String(cashRow.data?.state ?? ""))) {
          return NextResponse.json({ success:false, code:"CASH_RECORD_REQUIRED",
            error:"Record the sealed cash collection or a documented exception before finishing this stop." },
            { status:428, headers:jsonHeaders() });
        }
      }
    }

    const result = await completeStop({
      stopId,
      routeId,
      machineId,
      filledItems,
      physicalRefillConfirmations: payload.physicalRefillConfirmations,
      extraItems,
      missingProducts,
      // The cash-step API has already persisted the bag or exception, and
      // the pilot policy guard above validates that server-side. The legacy
      // completeStop cash flags are unrelated to the dedicated custody
      // ledger; never propagate client cash flags into inventory completion.
      cashCollected: false,
      cashBagId: "",
      banknoteTopup: suppliedBanknoteTopup,
      manualReview: payload.manualReview,
      notes: String(payload.notes ?? ""),
      completionPhotoUrl: payload.completionPhotoUrl ? String(payload.completionPhotoUrl) : null,
      completionPhotoPath: payload.completionPhotoPath ? String(payload.completionPhotoPath) : null,
      completionPhotoOriginalName: payload.completionPhotoOriginalName ? String(payload.completionPhotoOriginalName) : null,
      completionPhotoUploadUnavailable: Boolean(payload.completionPhotoUploadUnavailable),
      issue,
      clientSubmissionId,
    });
    statusCode = responseStatusForCompleteStop(result);

    console.info("[operator:complete-stop-api] Response ready", {
      ...baseLog,
      machine_id: machineId,
      client_submission_id: clientSubmissionId,
      payload_size: payloadByteSize(payloadText, request.headers.get("content-length")),
      refill_line_count: filledItems.length,
      response_status_code: statusCode,
      response_content_type: "application/json",
      error_code: result.success ? null : result.code ?? null,
      error_message: result.success ? null : result.error ?? null,
    });

    let xyState="unknown";
    if(result.success){
      try {
        const db=getSupabaseAdminClient();
        if(db){
          const rows=await Promise.all(["xy_pending_slot_changes","xy_stop_quantity_syncs"].map(table=>
            db.from(table).select("status").eq("route_stop_id",stopId).in("status",["pending","conflict"])));
          if(!rows.some(r=>r.error)) xyState=rows.some(r=>r.data?.some(x=>x.status==="conflict"))?"conflict":rows.some(r=>r.data?.length)?"pending":"clear";
        }
      }catch{ /* A monitoring outage must never reverse a physical receipt. */ }
    }
    return NextResponse.json({...result,xyState}, { status: statusCode, headers: jsonHeaders() });
  } catch (error) {
    statusCode = 500;
    console.error("[operator:complete-stop-api] Unexpected failure", {
      ...baseLog,
      machine_id: payload?.machineId ?? null,
      payload_size: payloadByteSize(payloadText, request.headers.get("content-length")),
      refill_line_count: Array.isArray(payload?.filledItems) ? payload.filledItems.length : null,
      response_status_code: statusCode,
      response_content_type: "application/json",
      supabase_error_code: error && typeof error === "object" ? (error as { code?: unknown }).code ?? null : null,
      supabase_error_message: errorMessage(error),
      error_stack: error instanceof Error ? error.stack : null,
      error,
    });
    return NextResponse.json(
      { success: false, code: "SERVER_ERROR", error: "Could not complete stop. Technical details are in the server logs." },
      { status: statusCode, headers: jsonHeaders() },
    );
  }
}
