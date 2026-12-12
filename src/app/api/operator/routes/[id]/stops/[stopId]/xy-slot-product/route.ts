import { isRouteScopeId } from "@/lib/route-scope-id";
import { NextResponse } from "next/server";
import { getAuthAccessToken, getCurrentProfile } from "@/lib/auth";
import { canAccessOperatorRoute } from "@/lib/authz";
import { buildOperatorRouteAccessContext } from "@/lib/operator-route-access";
import { getSupabaseAdminClient, getSupabaseServerClient } from "@/lib/supabase-server";
import { readXyMachineLayout, setXySlotProduct, verifyXySlot } from "@/lib/xy-vms-control";
import { resolveXyProductChangeQuantity, isRetryableXyProductResponse } from "@/lib/xy-product-change-quantity";
import {strictSameOrigin} from "@/lib/request-origin";
import {isTerminalRouteStatus} from "@/lib/route-workflow";
import {inspectorSlotCode,isPhotoCorrectionCandidate,photoCorrectionBaselineMatches,type InspectorResult} from "@/lib/xy-photo-selection-inspector";
import {currentCompletionPhoto,photoAuditState,photoEventId,writePhotoAudit,PHOTO_CORRECTION_APPROVED,PHOTO_CORRECTION_VERIFIED,PHOTO_CORRECTION_UNVERIFIED,PHOTO_CORRECTION_REJECTED,type PhotoScope} from "@/lib/route-photo-inspection-audit";

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function toPositiveNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; stopId: string }> },
) {
  const { id: routeId, stopId } = await params;
  if (!isRouteScopeId(routeId) || !isRouteScopeId(stopId)) {
    return NextResponse.json({ success: false, error: "Invalid route or stop." }, { status: 400 });
  }

  const accessToken = await getAuthAccessToken();
  const profile = await getCurrentProfile();
  const supabase = getSupabaseServerClient(accessToken);
  if (!accessToken || !profile || !supabase) {
    return NextResponse.json({ success: false, error: "Session expired." }, { status: 401 });
  }

  let body: { slotCode?: unknown; productId?: unknown; expectedVmsProductId?: unknown; smartRouteSwap?: unknown; queueOnOffline?: unknown; physicalChangeConfirmed?: unknown; laneDisabledConfirmed?: unknown; actualSlotQty?: unknown; priceLyd?: unknown; photoInspectionId?:unknown; photoConfirmedQty?:unknown; photoLaneChecked?:unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request." }, { status: 400 });
  }

  const photoInspectionId=String(body.photoInspectionId??"").trim();
  const photoCorrection=body.photoInspectionId!==undefined;
  if(photoCorrection&&(!isUuid(photoInspectionId)||!strictSameOrigin(request)||profile.active_status!=="active"||body.physicalChangeConfirmed!==true||body.laneDisabledConfirmed!==true||body.photoLaneChecked!==true||typeof body.photoConfirmedQty!=="number"||!Number.isSafeInteger(body.photoConfirmedQty)||body.photoConfirmedQty<=0||body.priceLyd===null||body.priceLyd===undefined||body.smartRouteSwap===true||body.actualSlotQty!==undefined&&body.actualSlotQty!==null))return NextResponse.json({success:false,error:"Confirm the entire physical lane, its unchanged count, disabled vending and correct price before approving."},{status:400});
  const slotCode = String(body.slotCode ?? "").trim();
  const productId = String(body.productId ?? "").trim();
  const requestedPrice = body.priceLyd === undefined || body.priceLyd === null
    ? null : Number(body.priceLyd);
  if (requestedPrice !== null && (!Number.isFinite(requestedPrice)
    || requestedPrice <= 0 || requestedPrice > 1000
    || Math.abs(requestedPrice * 100 - Math.round(requestedPrice * 100)) > 0.0001)) {
    return NextResponse.json({ success: false, error: "Enter a positive LYD selling price with up to two decimals." }, { status: 400 });
  }
  const smartRouteSwapRequested = body.smartRouteSwap === true;
  const quantityEdited = body.actualSlotQty !== undefined && body.actualSlotQty !== null;
  if (quantityEdited && (
    typeof body.actualSlotQty !== "number"
    || !Number.isSafeInteger(body.actualSlotQty)
    || body.actualSlotQty < 0
  )) {
    return NextResponse.json({ success: false, error: "Enter a valid final selection quantity (zero is allowed)." }, { status: 400 });
  }
  const verifiedPhysicalSwap = body.physicalChangeConfirmed === true
    && body.laneDisabledConfirmed === true && quantityEdited;
  if (smartRouteSwapRequested && quantityEdited && !verifiedPhysicalSwap) {
    return NextResponse.json({
      success: false,
      error: "Smart Route replacements require the old stock to be returned and the physical lane change confirmed.",
    }, { status: 409 });
  }
  // A normal product-label change preserves the CURRENT XY lane quantity
  // unless an operator explicitly edited the final count. Offline retries are
  // allowed only when that unchanged baseline can be safely verified again.
  const queueOnOffline = !photoCorrection && body.queueOnOffline !== false
    && ((!smartRouteSwapRequested && !quantityEdited) || verifiedPhysicalSwap);
  const zeroStockRelabel = false;
  const actualSlotQty = quantityEdited ? Number(body.actualSlotQty) : null;
  if (!/^\d{3,4}$/.test(slotCode) || Number(slotCode)<1 || Number(slotCode)>60 || !isUuid(productId)) {
    return NextResponse.json({ success: false, error: "Choose a valid slot and product." }, { status: 400 });
  }

  const [{ data: route, error: routeError }, { data: stop, error: stopError }] = await Promise.all([
    supabase.from("routes").select("id, operator_id, status").eq("id", routeId).maybeSingle(),
    supabase.from("route_stops").select("id, route_id, machine_id, status").eq("id", stopId).maybeSingle(),
  ]);
  if (routeError || stopError) {
    return NextResponse.json({ success: false, error: "Could not load this route stop." }, { status: 500 });
  }
  if (!route || !stop || stop.route_id !== routeId) {
    return NextResponse.json({ success: false, error: "Route stop not found." }, { status: 404 });
  }

  const routeAccessProfile = await buildOperatorRouteAccessContext(supabase, profile);
  if (!canAccessOperatorRoute(routeAccessProfile, route.operator_id)) {
    return NextResponse.json({ success: false, error: "This route is not assigned to you." }, { status: 403 });
  }
  if (isTerminalRouteStatus(route.status) || ["completed", "reviewed", "skipped", "cancelled", "canceled"].includes(String(stop.status ?? "").toLowerCase())) {
    return NextResponse.json({ success: false, error: "This stop is already closed." }, { status: 409 });
  }

  const adminClient=getSupabaseAdminClient();
  if(photoCorrection&&!adminClient)return NextResponse.json({success:false,error:"Protected photo audit unavailable."},{status:503});
  const admin = adminClient ?? supabase;
  const photoScope:PhotoScope={routeId,stopId,machineId:String(stop.machine_id),profile};
  let photoProof:string|null=null,photoRow:InspectorResult|null=null;
  if(photoCorrection){
    if(isTerminalRouteStatus(route.status)||!["picked","in_progress","arrived","refilling","cash_collected","issue_reported"].includes(String(stop.status)))return NextResponse.json({success:false,error:"Photo corrections require an active visit at the actual machine."},{status:409});
    try{
      photoProof=await currentCompletionPhoto(admin,photoScope);
      if(!photoProof)return NextResponse.json({success:false,error:"No current saved refill proof."},{status:409});
      const state=await photoAuditState(admin,photoScope,photoProof);
      const inspection=state.inspection;
      const candidate=inspection?.results.find(row=>row.slotCode===inspectorSlotCode(slotCode));
      const age=Date.now()-Date.parse(inspection?.analyzedAt??"");
      if(!inspection||inspection.inspectionId!==photoInspectionId||!Number.isFinite(age)||age<0||age>60*60*1000||state.deferred||state.corrections[inspectorSlotCode(slotCode)??""]||!isPhotoCorrectionCandidate(candidate)||candidate.referenceChecked!==true||candidate.detectedProductId!==productId)return NextResponse.json({success:false,error:"This suggestion is stale, ambiguous, already submitted or no longer matches the saved photo. Use manual review."},{status:409});
      photoRow=candidate;
    }catch{return NextResponse.json({success:false,error:"Could not verify saved photo approval evidence."},{status:503});}
  }
  const [{ data: machine, error: machineError }, { data: product, error: productError }, { data: mapping, error: mappingError }] = await Promise.all([
    admin
      .from("machines")
      .select("id, name, machine_code, vms_machine_id")
      .eq("id", stop.machine_id)
      .maybeSingle(),
    admin
      .from("products")
      .select("id, name, active, image_url, vms_selling_price_lyd, current_selling_price_lyd")
      .eq("id", productId)
      .maybeSingle(),
    admin
      .from("vms_product_mappings")
      .select("vms_product_id, vms_product_name, match_status, last_seen_at")
      .eq("product_id", productId)
      .eq("match_status", "confirmed")
      .not("vms_product_id", "is", null)
      .order("last_seen_at", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (machineError || !machine?.vms_machine_id) {
    return NextResponse.json({ success: false, error: "This machine is not linked to XY." }, { status: 409 });
  }
  if (productError || !product?.active) {
    return NextResponse.json({ success: false, error: "That product is not active." }, { status: 409 });
  }
  if (mappingError || !mapping?.vms_product_id) {
    return NextResponse.json({ success: false, error: "That product does not have a confirmed XY mapping yet." }, { status: 409 });
  }

  // Never allow a normal product edit to bypass machine visibility or use
  // an arbitrary one of several conflicting confirmed vendor identities.
  const [{data: physicalOverrides,error:physicalOverrideError},{data: confirmedMappings,error:confirmedMappingError}] = await Promise.all([
    admin.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",stop.machine_id),
    admin.from("vms_product_mappings").select("vms_product_id").eq("product_id",productId).eq("match_status","confirmed").not("vms_product_id","is",null).limit(100),
  ]);
  if(physicalOverrideError||confirmedMappingError) return NextResponse.json({success:false,error:"Could not verify physical selection and product mapping."},{status:503});
  if((physicalOverrides??[]).some(row=>Number(row.slot_code)===Number(slotCode))) return NextResponse.json({success:false,error:"This selection is marked physically absent. Ask management to verify the layout."},{status:409});
  const confirmedVendorIds=new Set((confirmedMappings??[]).map(row=>String(row.vms_product_id??"").trim()));
  if((confirmedMappings??[]).length>=100||confirmedVendorIds.size!==1||!confirmedVendorIds.has(String(mapping.vms_product_id))) return NextResponse.json({success:false,error:"This product has ambiguous XY mappings. Management must resolve them before changing a selection."},{status:409});

  let smartRouteSwap: {
    fromProductId: string;
    returnCurrentQty: number;
  } | null = null;

  if (smartRouteSwapRequested) {
    const { data: smartRows, error: smartRowsError } = await admin
      .from("route_stop_items")
      .select("product_id, source, slot_allocations")
      .eq("route_stop_id", stopId)
      .eq("source", "smart_ai_plan");
    if (smartRowsError) {
      return NextResponse.json({ success: false, error: "Could not verify the Smart Route product-change plan." }, { status: 500 });
    }

    for (const row of smartRows ?? []) {
      if (String(row.product_id ?? "") !== productId) continue;
      const allocations = Array.isArray(row.slot_allocations) ? row.slot_allocations : [];
      const allocation = allocations.find((value: any) => (
        String(value?.slot_code ?? "").trim() === slotCode
        && String(value?.transition_mode ?? "") === "replace_now"
        && value?.substituted === true
        && String(value?.from_product_id ?? "").trim()
        && Number(value?.return_current_qty ?? 0) > 0
      ));
      if (!allocation) continue;
      smartRouteSwap = {
        fromProductId: String(allocation.from_product_id),
        returnCurrentQty: Number(allocation.return_current_qty),
      };
      break;
    }

    if (!smartRouteSwap) {
      return NextResponse.json({
        success: false,
        error: "This XY change does not match the current Smart Route swap plan. Refresh the stop before continuing.",
      }, { status: 409 });
    }

    const { data: returnRows, error: returnError } = await admin
      .from("inventory_adjustments")
      .select("quantity, notes")
      .eq("route_stop_id", stopId)
      .eq("machine_id", stop.machine_id)
      .eq("product_id", smartRouteSwap.fromProductId)
      .eq("adjustment_type", "returned_from_machine")
      .eq("reason", "Product replaced")
      .eq("status", "confirmed");
    if (returnError) {
      return NextResponse.json({ success: false, error: "Could not verify the old-product return before changing XY." }, { status: 500 });
    }
    const recordedReturnQty = (returnRows ?? [])
      .filter((row: any) => (
        String(row.notes ?? "").startsWith("Smart Route product swap")
        && String(row.notes ?? "").includes(`lane ${slotCode}`)
      ))
      .reduce((sum: number, row: any) => sum + Math.max(0, Number(row.quantity ?? 0)), 0);
    if (recordedReturnQty < smartRouteSwap.returnCurrentQty) {
      return NextResponse.json({
        success: false,
        error: `Record the ${smartRouteSwap.returnCurrentQty} returned old units before changing this Smart Route lane in XY.`,
      }, { status: 409 });
    }
  }

  // A response can be lost after the durable intent is saved. For an ordinary
  // product-only relabel, recover the exact saved request before requiring
  // another vendor read. Never resend a command or accept a different price,
  // product, baseline, physical swap, or explicit quantity on this path.
  if (queueOnOffline && !smartRouteSwapRequested && !quantityEdited && !verifiedPhysicalSwap && !photoCorrection && body.expectedVmsProductId != null) {
    const { data: replay, error: replayError } = await admin.from("xy_pending_slot_changes")
      .select("id,route_id,route_stop_id,previous_vms_product_id,previous_stock_qty,target_product_id,target_vms_product_id,target_stock_qty,target_price_lyd,physical_change_confirmed,lane_disabled_confirmed,smart_route_swap,status")
      .eq("machine_id", machine.id).eq("slot_code", slotCode).eq("status", "pending").maybeSingle();
    if (replayError) return NextResponse.json({success:false,error:"Could not check the saved selection request. Retry before sending another change."},{status:503});
    if (replay && replay.route_id === routeId && replay.route_stop_id === stopId
      && replay.target_product_id === productId && String(replay.target_vms_product_id) === String(mapping.vms_product_id)
      && String(replay.previous_vms_product_id) === String(body.expectedVmsProductId).trim()
      && Number(replay.target_stock_qty) === Number(replay.previous_stock_qty)
      && replay.previous_stock_qty != null && replay.target_stock_qty != null
      && !replay.physical_change_confirmed && !replay.lane_disabled_confirmed && !replay.smart_route_swap
      && (requestedPrice === null || Number(replay.target_price_lyd) === requestedPrice)) {
      return NextResponse.json({success:true,verified:false,queued:true,queueId:replay.id,targetStockQty:Number(replay.target_stock_qty),code:"XY_ACCEPTED_PENDING_VERIFICATION",message:"Already saved in Snacky. XY verification is still pending."},{status:202});
    }
  }

  const beforeLayout = await readXyMachineLayout(String(machine.vms_machine_id));
  const matchingBeforeSlots = beforeLayout.filter((slot) => Number(slot.slotCode) === Number(slotCode));
  const beforeSlot = matchingBeforeSlots.length === 1 && matchingBeforeSlots[0].slotCode === slotCode ? matchingBeforeSlots[0] : null;
  if (!beforeSlot) {
    return NextResponse.json({ success: false, error: "XY no longer reports that slot. Refresh the machine layout." }, { status: 409 });
  }

  if (body.expectedVmsProductId !== undefined && String(body.expectedVmsProductId ?? "").trim() !== String(beforeSlot.vmsProductId ?? "").trim()) {
    return NextResponse.json({success:false,error:"The selection product changed since it was displayed. Refresh XY and check the physical lane again."},{status:409});
  }
  if (!beforeSlot.vmsProductId || /^(?:0+|null|undefined)$/i.test(beforeSlot.vmsProductId) || beforeSlot.capacity === null || !Number.isSafeInteger(beforeSlot.capacity) || beforeSlot.capacity <= 0 || beforeSlot.currentQty === null || beforeSlot.currentQty > beforeSlot.capacity) {
    return NextResponse.json({success:false,error:"XY did not provide a reliable configured selection. Check its physical configuration before editing."},{status:409});
  }

  if(photoCorrection){
    if(!photoRow||!photoProof||!photoCorrectionBaselineMatches(photoRow,beforeSlot,body.photoConfirmedQty)||beforeLayout.filter(row=>inspectorSlotCode(row.slotCode)===photoRow?.slotCode).length!==1||String(mapping.vms_product_id)!==photoRow.detectedVmsProductId)return NextResponse.json({success:false,error:"The product, count, price, capacity or confirmed mapping changed since the photo inspection. Do not overwrite the lane; check it manually."},{status:409});
    const [{data:targetRows,error:confirmedError},{data:ownerRows,error:ownerError},{data:hidden,error:hiddenError},{data:quantityPending,error:quantityError},{data:smartRows,error:smartError}]=await Promise.all([
      admin.from("vms_product_mappings").select("product_id,vms_product_id").eq("match_status","confirmed").eq("product_id",productId).limit(100),
      admin.from("vms_product_mappings").select("product_id,vms_product_id").eq("match_status","confirmed").eq("vms_product_id",String(mapping.vms_product_id)).limit(100),
      admin.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",machine.id),
      admin.from("xy_stop_quantity_syncs").select("slot_code").eq("machine_id",machine.id).eq("status","pending"),
      admin.from("route_stop_items").select("slot_allocations").eq("route_stop_id",stopId).eq("source","smart_ai_plan")
    ]);
    if(confirmedError||ownerError||hiddenError||quantityError||smartError)return NextResponse.json({success:false,error:"Could not check pending writes and product mapping."},{status:503});
    const targetMappings=targetRows??[];
    const owners=ownerRows??[];
    if(targetMappings.length>=100||owners.length>=100||new Set(targetMappings.map(row=>String(row.vms_product_id))).size!==1||targetMappings.some(row=>String(row.vms_product_id)!==String(mapping.vms_product_id))||owners.some(row=>String(row.product_id)!==productId)||!owners.length||(hidden??[]).some(row=>inspectorSlotCode(row.slot_code)===photoRow?.slotCode)||(quantityPending??[]).some(row=>inspectorSlotCode(row.slot_code)===photoRow?.slotCode)||(smartRows??[]).some(row=>Array.isArray(row.slot_allocations)&&row.slot_allocations.some((a:{slot_code?:unknown;substituted?:unknown;transition_mode?:unknown})=>inspectorSlotCode(a.slot_code)===photoRow?.slotCode&&(a.substituted===true||a.transition_mode==="replace_now"))))return NextResponse.json({success:false,error:"Unclear mapping, hidden selection, pending quantity change or planned product swap. Use the normal approved machine workflow."},{status:409});
  }
  const currentStockQty = beforeSlot.currentQty;
  if (!smartRouteSwap && (currentStockQty === null || !Number.isSafeInteger(Number(currentStockQty)) || Number(currentStockQty) < 0)) {
    return NextResponse.json({
      success: false,
      code: "MISSING_XY_STOCK_QTY",
      error: "XY did not report a reliable current stock quantity for this slot. Snacky will not change the product until the lane can be read safely.",
    }, { status: 409 });
  }
  const resolvedQuantity = resolveXyProductChangeQuantity({
    currentStockQty: currentStockQty === null ? null : Number(currentStockQty),
    explicitFinalQty: actualSlotQty,
    smartRouteSwap: Boolean(smartRouteSwap),
  });
  const targetStockQty = resolvedQuantity.targetStockQty;
  if (targetStockQty > 500 || (beforeSlot.capacity !== null && targetStockQty > beforeSlot.capacity)) {
    return NextResponse.json({ success: false, code: "XY_CAPACITY_EXCEEDED", error: "Actual lane stock exceeds the XY lane capacity." }, { status: 400 });
  }

  // An existing pending operation wins. Never allow two remote writers to race
  // over the same physical lane when the machine reconnects.
  const { data: pendingLane, error: pendingLaneError } = await admin.from("xy_pending_slot_changes")
    .select("id,route_id,route_stop_id,target_product_id,target_stock_qty,target_price_lyd,status")
    .eq("machine_id", machine.id).eq("slot_code", slotCode).eq("status", "pending")
    .maybeSingle();
  if (pendingLaneError) {
    return NextResponse.json({ success: false, error: "Could not verify queued XY lane changes." }, { status: 500 });
  }
  if (pendingLane) {
    if(photoCorrection)return NextResponse.json({success:false,error:"A pending XY change already exists. No photo correction sent."},{status:409});
    if (pendingLane.route_id === routeId && pendingLane.route_stop_id === stopId && pendingLane.target_product_id === productId) {
      if (requestedPrice !== null && Number(pendingLane.target_price_lyd) !== requestedPrice) {
        return NextResponse.json({success:false,code:"XY_QUEUED_PRICE_DIFFERS",error:"This lane already has a saved request with a different price. Wait for verification or ask management to resolve it."},{status:409});
      }
      if (queueOnOffline && verifiedPhysicalSwap && Number(pendingLane.target_stock_qty ?? -1) !== targetStockQty) {
        const { error: correctionError } = await admin.from("xy_pending_slot_changes")
          .update({ target_stock_qty: targetStockQty, updated_at: new Date().toISOString() })
          .eq("id", pendingLane.id).eq("status", "pending");
        if (correctionError) {
          return NextResponse.json({
            success: false, code: "XY_QUEUE_QUANTITY_UPDATE_FAILED",
            error: "Could not update the saved lane quantity. Keep the lane disabled and ask an admin.",
          }, { status: 409 });
        }
      }
      if (!verifiedPhysicalSwap && Number(pendingLane.target_stock_qty ?? -1) !== targetStockQty) {
        return NextResponse.json({
          success: false, code: "XY_QUEUED_QUANTITY_DIFFERS",
          error: "This slot already has a queued change with a different quantity. Ask an admin to review it rather than overwriting stock.",
        }, { status: 409 });
      }
      return NextResponse.json({
        success: true, verified: false, queued: true, queueId: pendingLane.id,
        targetStockQty,
        error: null, message: "Change saved in Snacky. XY will retry when connected, only if the original product and stock count still match.",
      }, { status: 202 });
    }
    return NextResponse.json({
      success: false, code: "XY_LANE_ALREADY_QUEUED",
      error: "This XY lane already has a different pending change. An admin must resolve it before another change is allowed.",
    }, { status: 409 });
  }

  const targetVmsProductId = String(mapping.vms_product_id);
  const machinePrices = Array.from(new Set(
    beforeLayout
      .filter((slot) => slot.vmsProductId === targetVmsProductId && slot.priceLyd !== null && slot.priceLyd > 0)
      .map((slot) => Number(slot.priceLyd)),
  ));

  if (machinePrices.length > 1 && requestedPrice === null) {
    return NextResponse.json({
      success: false,
      error: `${product.name} currently has more than one XY price on this machine. Snacky will not guess which price to use.`,
      code: "AMBIGUOUS_MACHINE_PRICE",
      prices: machinePrices,
    }, { status: 409 });
  }

  let priceLyd: number | null = requestedPrice ?? (machinePrices.length > 0 ? machinePrices[0] : null);
  if (!priceLyd) {
    const { data: catalog } = await admin
      .from("vms_product_catalog_snapshots")
      .select("selling_price_lyd")
      .eq("vms_product_id", targetVmsProductId)
      .not("selling_price_lyd", "is", null)
      .order("captured_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    priceLyd = toPositiveNumber(catalog?.selling_price_lyd)
      ?? toPositiveNumber(product.vms_selling_price_lyd)
      ?? toPositiveNumber(product.current_selling_price_lyd);
  }

  if (!priceLyd) {
    return NextResponse.json({
      success: false,
      error: "XY has no reliable selling price for that product, so Snacky will not change the slot yet.",
      code: "MISSING_XY_PRICE",
    }, { status: 409 });
  }

  if(photoCorrection){
    try{
      if(!photoRow||!photoProof||await currentCompletionPhoto(admin,photoScope)!==photoProof)return NextResponse.json({success:false,error:"Photo was replaced. Analyze the current proof."},{status:409});
      const {data:activeStop,error:activeError}=await admin.from("route_stops").select("status,route_id,machine_id").eq("id",stopId).maybeSingle();
      const {data:activeRoute,error:activeRouteError}=await admin.from("routes").select("operator_id,status").eq("id",routeId).maybeSingle();
      if(activeError||activeRouteError||!activeStop||!activeRoute||activeStop.route_id!==routeId||activeStop.machine_id!==stop.machine_id||activeRoute.operator_id!==route.operator_id||isTerminalRouteStatus(activeRoute.status)||!["picked","in_progress","arrived","refilling","cash_collected","issue_reported"].includes(String(activeStop.status)))return NextResponse.json({success:false,error:"Visit changed during approval. No correction sent."},{status:409});
      const latestAudit=await photoAuditState(admin,photoScope,photoProof);
      if(latestAudit.inspection?.inspectionId!==photoInspectionId||latestAudit.deferred||latestAudit.corrections[photoRow.slotCode])return NextResponse.json({success:false,error:"Photo review already closed or correction already submitted."},{status:409});
      const fresh=await readXyMachineLayout(String(machine.vms_machine_id));
      const slots=fresh.filter(row=>row.slotCode===slotCode);
      if(slots.length!==1||!photoCorrectionBaselineMatches(photoRow,slots[0],body.photoConfirmedQty))return NextResponse.json({success:false,error:"Live XY changed before sending the correction. No write sent."},{status:409});
      await writePhotoAudit(admin,photoScope,{id:photoEventId("photo_correction",photoInspectionId,photoRow.slotCode),action:PHOTO_CORRECTION_APPROVED,proofPath:photoProof,inspectionId:photoInspectionId,slotCode:photoRow.slotCode,summary:"Operator checked entire physical lane, paused vending and approved product, quantity and price",before:slots[0],after:{productId,priceLyd,stockQty:targetStockQty}});
    }catch{return NextResponse.json({success:false,error:"Could not save a unique approval or recheck live XY. Do not resend an already submitted correction."},{status:409});}
  }
  // Persist the authorized intent BEFORE sending XY a command. A timeout,
  // restart, or failed readback must not lose the desired product/price.
  let reservedQueueId: string | null = null;
  if (queueOnOffline && currentStockQty !== null && beforeSlot.vmsProductId) {
    const {data: reserved,error: reserveError}=await admin.from("xy_pending_slot_changes").insert({
      route_id: routeId,
      route_stop_id: stopId,
      machine_id: machine.id,
      vms_machine_id: String(machine.vms_machine_id),
      slot_code: slotCode,
      previous_vms_product_id: beforeSlot.vmsProductId,
      previous_stock_qty: Number(currentStockQty),
      target_product_id: product.id,
      target_vms_product_id: targetVmsProductId,
      target_price_lyd: priceLyd,
      target_stock_qty: targetStockQty,
      physical_change_confirmed: verifiedPhysicalSwap,
      lane_disabled_confirmed: verifiedPhysicalSwap,
      zero_stock_relabel: zeroStockRelabel,
      smart_route_swap: Boolean(smartRouteSwap),
      created_by_user_id: profile.id,
      next_attempt_at: new Date(Date.now()+10*60_000).toISOString(),
      last_error: "XY command intent saved; awaiting first verification.",
    }).select("id").single();
    if(reserveError||!reserved) return NextResponse.json({success:false,code:"XY_QUEUE_SAVE_FAILED",error:"Could not reserve this selection for durable verification. No XY command sent."},{status:409});
    reservedQueueId=String(reserved.id);
  }
  const settleReserved = async (status:"verified"|"conflict"|"pending",lastError:string|null) => {
    if(!reservedQueueId) return true;
    const {data,error}=await admin.from("xy_pending_slot_changes").update({
      status,last_error:lastError,updated_at:new Date().toISOString(),
      ...(status==="verified"?{verified_at:new Date().toISOString()}:{}),
    }).eq("id",reservedQueueId).eq("status","pending").eq("attempt_count",0).select("id").maybeSingle();
    return !error&&Boolean(data);
  };
  const queuedResponse=(message:string,writeAccepted?:boolean)=>NextResponse.json({
    success:true,verified:false,queued:true,queueId:reservedQueueId,targetStockQty,writeAccepted:writeAccepted===true,
    code: "XY_ACCEPTED_PENDING_VERIFICATION",message,
  },{status:202});

  let write: Awaited<ReturnType<typeof setXySlotProduct>>;
  try {
    write = await setXySlotProduct({
      vmsMachineId: String(machine.vms_machine_id),
      slotCode,
      vmsProductId: targetVmsProductId,
      priceLyd,
      stockQty: targetStockQty,
    });
  } catch {
    if(reservedQueueId){
      await settleReserved("pending","XY response unavailable; delivery uncertain. Automatic readback required.");
      return queuedResponse("Saved in Snacky. XY response is uncertain; automatic verification will continue.");
    }
    return NextResponse.json({success:false,verified:false,error:"XY response unavailable. The change is not verified. Check live XY before sending another command."},{status:503});
  }

  if (!write.accepted) {
    if(photoCorrection&&photoProof&&photoRow){
      try{await writePhotoAudit(admin,photoScope,{action:PHOTO_CORRECTION_REJECTED,proofPath:photoProof,inspectionId:photoInspectionId,slotCode:photoRow.slotCode,summary:"XY rejected photo-approved correction",before:beforeSlot,after:{accepted:false,code:write.code??null}});}catch{return NextResponse.json({success:false,verified:false,error:"Correction was not verified and audit failed. Do not resend; check XY."},{status:503});}
    }
    await admin.from("system_activity_logs").insert({
      actor_user_id: profile.id,
      actor_team_member_id: profile.team_member_id,
      actor_name: profile.full_name,
      actor_role: profile.role,
      action: "xy_slot_product_change_rejected",
      entity_type: "machine_xy_layout",
      entity_id: machine.id,
      entity_label: machine.name ?? machine.machine_code ?? machine.id,
      before_data: beforeSlot,
      after_data: beforeSlot,
      metadata: {
        route_id: routeId,
        route_stop_id: stopId,
        ...(photoCorrection?{photo_inspection_id:photoInspectionId,proof_path:photoProof,source:"photo_inspector"}:{}),
        vms_machine_id: machine.vms_machine_id,
        selected_product_id: product.id,
        selected_vms_product_id: targetVmsProductId,
        slot_code: slotCode,
        price_source: machinePrices.length === 1 ? "same_machine_existing_product" : "xy_catalog_or_product",
        xy_http_status: write.httpStatus,
        xy_code: write.code,
        xy_message: write.message,
        xy_stock_qty_sent: targetStockQty,
        stock_preserved: resolvedQuantity.stockPreserved,
        explicit_quantity_edit: resolvedQuantity.quantityEdited,
        accepted: false,
        smart_route_swap: Boolean(smartRouteSwap),
      },
      summary: `XY rejected slot ${slotCode} product change before machine verification`,
    });

    const xyMachineOffline = /设备不在线|device\s*(?:is\s*)?offline|machine\s*(?:is\s*)?offline|not\s+online/i.test(String(write.message ?? ""));
    if (reservedQueueId) {
      if(isRetryableXyProductResponse(write)){
        await settleReserved("pending","XY temporarily unavailable or response uncertain; automatic verification scheduled.");
        return queuedResponse("Saved in Snacky. XY will check and safely retry when available.");
      }
      if(!await settleReserved("conflict",`XY rejected product change: ${write.message??write.code??"unknown"}`)){
        return queuedResponse("XY rejected the change but the queue status could not be confirmed; verification remains pending.");
      }
    }
    return NextResponse.json({
      success: false,
      verified: false,
      writeAccepted: false,
      xyCode: write.code,
      xyMessage: write.message,
      code: xyMachineOffline ? "XY_MACHINE_OFFLINE" : "XY_WRITE_REJECTED",
      error: xyMachineOffline
        ? "XY says this machine is offline. No product change was made. Check machine power and internet/SIM connection. If powered on, do not mark it as having no electricity. Retry after XY reconnects. Do not load the replacement product until XY verifies the lane change."
        : write.message
          ? `XY rejected this change: ${write.message} No machine change was made.`
          : "XY rejected this change before it reached the machine. No machine change was made.",
      slot: beforeSlot,
    }, { status: xyMachineOffline ? 503 : 502 });
  }

  let verification: Awaited<ReturnType<typeof verifyXySlot>>;
  try {
    verification = await verifyXySlot({
      vmsMachineId: String(machine.vms_machine_id),
      slotCode,
      expectedVmsProductId: targetVmsProductId,
      expectedPriceLyd: priceLyd,
      expectedStockQty: targetStockQty,
    });
  } catch {
    verification={verified:false,state:null};
  }

  const {error:verificationAuditError}=await admin.from("system_activity_logs").insert({
    actor_user_id: profile.id,
    actor_team_member_id: profile.team_member_id,
    actor_name: profile.full_name,
    actor_role: profile.role,
    action: verification.verified ? "xy_slot_product_change" : "xy_slot_product_change_unverified",
    entity_type: "machine_xy_layout",
    entity_id: machine.id,
    entity_label: machine.name ?? machine.machine_code ?? machine.id,
    before_data: beforeSlot,
    after_data: verification.state ?? {
      slotCode,
      vmsProductId: targetVmsProductId,
      productName: product.name,
      priceLyd,
    },
    metadata: {
      route_id: routeId,
      route_stop_id: stopId,
      ...(photoCorrection?{photo_inspection_id:photoInspectionId,proof_path:photoProof,source:"photo_inspector"}:{}),
      vms_machine_id: machine.vms_machine_id,
      selected_product_id: product.id,
      selected_vms_product_id: targetVmsProductId,
      price_source: machinePrices.length === 1 ? "same_machine_existing_product" : "xy_catalog_or_product",
      xy_http_status: write.httpStatus,
      xy_code: write.code,
      xy_message: write.message,
      xy_stock_qty_sent: targetStockQty,
      stock_preserved: resolvedQuantity.stockPreserved,
      explicit_quantity_edit: resolvedQuantity.quantityEdited,
      verified: verification.verified,
      smart_route_swap: Boolean(smartRouteSwap),
    },
    summary: `XY slot ${slotCode}: ${beforeSlot.productName ?? beforeSlot.vmsProductId ?? "empty"} → ${product.name}`,
  });

  if(photoCorrection){
    try{
      if(!photoProof||!photoRow)throw Error("No photo scope");
      await writePhotoAudit(admin,photoScope,{action:verification.verified?PHOTO_CORRECTION_VERIFIED:PHOTO_CORRECTION_UNVERIFIED,proofPath:photoProof,inspectionId:photoInspectionId,slotCode:photoRow.slotCode,summary:verification.verified?"Photo-approved product, count and price verified by XY":"XY acknowledged photo-approved correction but readback did not verify",before:beforeSlot,after:{verified:verification.verified,state:verification.state??null}});
    }catch{return NextResponse.json({success:false,verified:false,writeAccepted:true,error:"XY response was received, but the verification audit could not be saved. Do not resend; management must check the machine."},{status:503});}
    if(verificationAuditError)console.warn("[photo-correction] Legacy activity log unavailable; signed verification saved");
  }

  if (!verification.verified) {
    // XY's acknowledgement confirms delivery of an instruction, NOT the lane's
    // actual product. Production readbacks sometimes catch up minutes later.
    // Persist the same carefully guarded pending operation used for offline XY
    // so the cron worker can read back and verify it without operator retries.
    // Never queue an unsafe explicit stock edit unless it was physically confirmed.
    if (reservedQueueId) {
      await settleReserved("pending","XY acknowledged the command, but product/price/quantity readback has not verified it.");
      return queuedResponse("XY accepted the instruction, but this lane is NOT verified yet. Snacky will keep checking.",true);
    }
    return NextResponse.json({
      success: false,
      verified: false,
      writeAccepted: write.accepted,
      xyCode: write.code,
      xyMessage: write.message,
      error: "XY accepted the change, but the machine has not reported the new slot yet. Do not send it again. Refresh XY after a moment.",
      slot: verification.state,
    }, { status: 409 });
  }

  if(reservedQueueId && !await settleReserved("verified",null)) return queuedResponse("XY readback matched, but Snacky could not confirm queue settlement. Automatic verification will continue.",true);
  return NextResponse.json({
    success: true,
    verified: true,
    targetStockQty,
    product: {
      id: product.id,
      name: product.name,
      imageUrl: product.image_url,
      vmsProductId: targetVmsProductId,
      vmsProductName: mapping.vms_product_name ?? product.name,
      priceLyd,
    },
    slot: verification.state,
  });
}
