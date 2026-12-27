import { after } from "next/server";
import { retryPendingStopXyQuantities } from "@/lib/xy-stop-quantity-sync";
import { isRouteScopeId } from "@/lib/route-scope-id";
import { NextResponse } from "next/server";
import { getAuthAccessToken, getCurrentProfile } from "@/lib/auth";
import { canAccessOperatorRoute } from "@/lib/authz";
import { buildOperatorRouteAccessContext } from "@/lib/operator-route-access";
import { getSupabaseAdminClient, getSupabaseServerClient } from "@/lib/supabase-server";
import { readXyMachineLayout } from "@/lib/xy-vms-control";

type SlotInput = { observedCapacity?:unknown; parentId?:unknown; observedQty?:unknown; observedPrice?:unknown; slotCode?: unknown; finalQty?: unknown; priceLyd?: unknown; expectedVmsProductId?: unknown };
const clean = (value: unknown) => String(value ?? "").trim();
const whole = (value: unknown) => value !== null && value !== undefined
  && typeof value !== "boolean" && String(value).trim() !== ""
  && Number.isSafeInteger(Number(value)) ? Number(value) : -1;

/** Save ONLY selected real XY final-lane quantities, never route bag refills.
 * The worker waits for Complete Stop and checks the live original product + stock
 * baseline before changing anything remotely.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; stopId: string }> }) {
  const { id: routeId, stopId } = await params;
  if (!isRouteScopeId(routeId) || !isRouteScopeId(stopId)) return NextResponse.json({ error: "Invalid stop." }, { status: 400 });
  const accessToken = await getAuthAccessToken();
  const profile = await getCurrentProfile();
  const client = getSupabaseServerClient(accessToken);
  if (!accessToken || !profile || !client) return NextResponse.json({ error: "Sign in again." }, { status: 401 });

  const [{ data: route, error: routeError }, { data: stop, error: stopError }] = await Promise.all([
    client.from("routes").select("id,operator_id,status").eq("id", routeId).maybeSingle(),
    client.from("route_stops").select("id,route_id,machine_id,status").eq("id", stopId).maybeSingle(),
  ]);
  if (routeError || stopError) return NextResponse.json({ error: "Could not load this route stop." }, { status: 500 });
  if (!route || !stop || stop.route_id !== routeId) return NextResponse.json({ error: "Stop not found." }, { status: 404 });
  const access = await buildOperatorRouteAccessContext(client, profile);
  if (!canAccessOperatorRoute(access, route.operator_id)) return NextResponse.json({ error: "Not assigned to this route." }, { status: 403 });
  if (["completed", "reviewed", "skipped", "cancelled", "canceled"].includes(clean(stop.status).toLowerCase())
    || ["completed", "reviewed", "cancelled", "canceled"].includes(clean(route.status).toLowerCase())) {
    return NextResponse.json({ error: "This route stop is already closed." }, { status: 409 });
  }

  let payload: Record<string, unknown>;
  try { payload = await request.json(); }
  catch { return NextResponse.json({ error: "Invalid quantity input." }, { status: 400 }); }
  if (!Array.isArray(payload.selections) || payload.selections.length > 120) {
    return NextResponse.json({ error: "Too many machine selections." }, { status: 400 });
  }
  const applyImmediately = payload.applyImmediately === true;
  const selections = payload.selections as SlotInput[];
  const requested = new Map<string, { finalQty: number | null; priceLyd: number | null; expectedVmsProductId?: string }>();
  for (const value of selections) {
    const slotCode = clean(value?.slotCode);
    const hasStock = value?.finalQty !== undefined && value?.finalQty !== null;
    const hasPrice = value?.priceLyd !== undefined && value?.priceLyd !== null;
    const finalQty = hasStock ? whole(value?.finalQty) : null;
    const priceLyd = hasPrice ? Number(value?.priceLyd) : null;
    if (!/^\d{3,4}$/.test(slotCode) || Number(slotCode) < 1 || Number(slotCode) > 60 || requested.has(slotCode)
      || (!hasStock && !hasPrice)
      || (hasStock && (finalQty === null || finalQty < 0))
      || (hasPrice && (priceLyd === null || !Number.isFinite(priceLyd)
        || priceLyd <= 0 || priceLyd > 1000
        || Math.abs(priceLyd * 100 - Math.round(priceLyd * 100)) > 0.0001))) {
      return NextResponse.json({ error: "Each selection must have a valid final quantity and/or price in LYD." }, { status: 400 });
    }
    const expectedVmsProductId = value.expectedVmsProductId === undefined ? undefined : clean(value.expectedVmsProductId);
    if (expectedVmsProductId !== undefined && (!expectedVmsProductId || /^(?:0+|null|undefined)$/i.test(expectedVmsProductId))) return NextResponse.json({error:"Refresh XY to verify the product before saving."},{status:409});
    requested.set(slotCode, { finalQty, priceLyd, expectedVmsProductId });
  }
  if (requested.size === 0) return NextResponse.json({ ok: true, queued: 0 });

  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Protected XY synchronization is unavailable." }, { status: 500 });
  const [{ data: machine, error: machineError }, { data: stock, error: stockError }, { data: relabels, error: relabelError }, { data: hidden, error: hiddenError }] = await Promise.all([
    admin.from("machines").select("id,vms_machine_id").eq("id", stop.machine_id).maybeSingle(),
    admin.from("latest_vms_stock_by_slot").select("slot_code,vms_product_id,current_qty,capacity,captured_at,import_batch_id")
      .eq("machine_id", stop.machine_id).in("slot_code", Array.from(requested.keys())),
    admin.from("xy_pending_slot_changes").select("id,slot_code,route_stop_id,target_vms_product_id,target_stock_qty,target_price_lyd,observed_capacity")
      .eq("machine_id", stop.machine_id).eq("status", "pending").in("slot_code", Array.from(requested.keys())),
    admin.from("xy_hidden_machine_selections").select("slot_code")
      .eq("machine_id", stop.machine_id).in("slot_code", Array.from(requested.keys())),
  ]);
  if (machineError || stockError || relabelError || hiddenError || !machine?.vms_machine_id) {
    return NextResponse.json({ error: "Could not verify the machine and its XY selections." }, { status: 500 });
  }
  if ((hidden ?? []).length) {
    return NextResponse.json({ error: "A selected lane is hidden because it is not physically present." }, { status: 409 });
  }
  const parents = new Map((relabels??[]).map(row=>[row.slot_code,row]));
  const batchId = clean((stock ?? [])[0]?.import_batch_id);
  const { data: priceRows, error: priceError } = batchId
    ? await admin.from("vms_stock_snapshots").select("slot_code,vms_selling_price_lyd")
        .eq("machine_id", stop.machine_id).eq("import_batch_id", batchId)
        .eq("source_provider", "xy").eq("import_row_status", "imported").in("slot_code", Array.from(requested.keys()))
    : { data: [], error: null };
  if (priceError) return NextResponse.json({ error: "Could not verify XY prices. No quantities were queued." }, { status: 503 });
  const priceBySlot = new Map((priceRows ?? []).map((row: any) =>
    [clean(row.slot_code), Number(row.vms_selling_price_lyd)] as const));
  const bySlot = new Map((stock ?? []).map((s: any) => [clean(s.slot_code), s]));
  // A confirmed selection edit should compare against a direct XY read, not
  // pretend the most recent import is current. If XY is offline, use the
  // explicit cached baseline and let the async worker detect any conflict.
  let directSlots: Awaited<ReturnType<typeof readXyMachineLayout>> | null = null;
  if (applyImmediately && payload.preferCachedBaseline !== true) {
    try {
      directSlots = await readXyMachineLayout(String(machine.vms_machine_id));
    } catch (error) {
      console.warn("[operator:save-selection] XY unreachable; queued with imported baseline", {
        routeId, stopId, error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // A multi-lane shortcut must never fall back to import data or relabel a lane.
  // Validate the complete set before the existing single atomic queue upsert.
  const liveCountsOnly = payload.liveCountsOnly === true;
  if (liveCountsOnly && (!directSlots || requested.size !== selections.length || requested.size < 2)) {
    return NextResponse.json({error:"Refresh XY and review the selected counts."},{status:409});
  }
  const directBySlot = new Map((directSlots ?? []).map((slot) => [slot.slotCode, slot]));
  const prepared = [];
  for (const [slotCode, selection] of requested) {
    const { finalQty, priceLyd } = selection;
    const input=selections.find(s=>clean(s.slotCode)===slotCode)!;
    const parent=parents.get(slotCode);
    if (liveCountsOnly && (parent || input.parentId || priceLyd !== null || finalQty === null ||
        !selection.expectedVmsProductId || input.observedQty === undefined)) {
      return NextResponse.json({error:"Review this lane separately.",slotCode},{status:409});
    }
    if(parent || input.parentId){
      if(!parent || parent.id!==input.parentId || parent.route_stop_id!==stopId ||
         parent.target_vms_product_id!==selection.expectedVmsProductId || !parent.observed_capacity ||
         (finalQty!==null && finalQty>parent.observed_capacity)){
        return NextResponse.json({error:"Selection changed. Check the saved replacement first."},{status:409});
      }
      prepared.push({
        route_id:routeId,route_stop_id:stopId,machine_id:stop.machine_id,vms_machine_id:String(machine.vms_machine_id),
        slot_code:slotCode,product_request_id:parent.id,edit_token:crypto.randomUUID(),
        expected_vms_product_id:parent.target_vms_product_id,expected_xy_qty:parent.target_stock_qty,
        max_capacity:parent.observed_capacity,target_qty:finalQty??parent.target_stock_qty,update_stock:finalQty!==null,
        expected_price_lyd:parent.target_price_lyd,target_price_lyd:priceLyd,apply_immediately:applyImmediately,
        status:"pending",attempt_count:0,next_attempt_at:new Date().toISOString(),updated_at:new Date().toISOString(),
        last_error:null,last_attempt_at:null,verified_at:null,created_by_user_id:profile.id,
      });
      continue;
    }
    const slot = bySlot.get(slotCode);
    const liveSlot = directBySlot.get(slotCode);
    if (directSlots && (!liveSlot || directSlots.filter(row => Number(row.slotCode) === Number(slotCode)).length !== 1)) {
      return NextResponse.json({ error: `Selection ${slotCode} is not present in XY's current layout.` }, { status: 409 });
    }
    // A direct but incomplete read is not an offline read. Never combine a
    // newly reported SKU with the previous SKU's cached quantity or price.
    const baselineQty = whole(directSlots ? liveSlot?.currentQty : slot?.current_qty);
    const capacity = whole(directSlots ? liveSlot?.capacity : slot?.capacity);
    const vmsProductId = clean(directSlots ? liveSlot?.vmsProductId : slot?.vms_product_id);
    if ((!directSlots && !slot) || !vmsProductId || /^(?:0+|null|undefined)$/i.test(vmsProductId)
      || baselineQty < 0 || capacity <= 0 || baselineQty > capacity
      || (finalQty !== null && finalQty > capacity)) {
      return NextResponse.json({ error: `Selection ${slotCode} is missing XY mapping, reliable stock/capacity, or exceeds its capacity.` }, { status: 409 });
    }
    if (selection.expectedVmsProductId !== undefined && selection.expectedVmsProductId !== vmsProductId) return NextResponse.json({error:`Selection ${slotCode} product changed. Refresh XY and check the physical lane again.`},{status:409});
    const originalPrice = directSlots ? liveSlot?.priceLyd : priceBySlot.get(slotCode);
    if (liveCountsOnly && (input.observedCapacity !== capacity || input.observedPrice !== originalPrice)) {
      return NextResponse.json({error:"Lane details changed. Review this lane separately.",slotCode},{status:409});
    }
    if ((finalQty!==null && input.observedQty!==undefined && input.observedQty!==baselineQty)
      || (priceLyd!==null && input.observedPrice!==undefined && input.observedPrice!==originalPrice)) {
      return NextResponse.json({error:"XY changed since editing. Check the physical selection before saving."},{status:409});
    }
    if (priceLyd !== null && (!originalPrice || !Number.isFinite(originalPrice) || originalPrice <= 0)) {
      return NextResponse.json({ error: `Selection ${slotCode} has no reliable previous XY price; retry after refreshing XY.` }, { status: 409 });
    }
    prepared.push({
      route_id: routeId, route_stop_id: stopId, machine_id: stop.machine_id,
      vms_machine_id: String(machine.vms_machine_id), slot_code: slotCode,
      product_request_id:null,edit_token:crypto.randomUUID(), expected_vms_product_id: vmsProductId,
      expected_xy_qty: baselineQty, target_qty: finalQty ?? baselineQty, max_capacity: capacity,
      expected_price_lyd: priceLyd === null ? null : originalPrice,
      target_price_lyd: priceLyd,
      update_stock: finalQty !== null,
      apply_immediately: applyImmediately,
      status: "pending", attempt_count: 0, next_attempt_at: new Date().toISOString(),
      last_error: null, verified_at: null, last_attempt_at: null,
      created_by_user_id: profile.id, updated_at: new Date().toISOString(),
    });
  }

  const { data: saved, error: saveError } = await admin.from("xy_stop_quantity_syncs")
    .upsert(prepared, { onConflict: "route_stop_id,slot_code" })
    .select("id,slot_code,status");
  if (saveError) {
    console.error("[operator:XY-quantity-queue] Save failed", { routeId, stopId, error: saveError });
    return NextResponse.json({ error: "Could not save XY selection changes. The route has not been completed; retry." }, { status: 409 });
  }
  if(applyImmediately && saved?.length) after(async()=>{ await retryPendingStopXyQuantities(saved.map(row=>row.id)); });
  return NextResponse.json({
    ok: true, queued: saved?.length ?? prepared.length,
    syncStatus: "pending",
    baselineSource: directSlots ? "xy_live" : "last_import",
    message: "Saved in Snacky. XY synchronization will run in the background.",
  });
}
