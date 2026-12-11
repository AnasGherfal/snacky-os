import { isRouteScopeId } from "@/lib/route-scope-id";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { getAuthAccessToken, getCurrentProfile } from "@/lib/auth";
import { canAccessOperatorRoute, isOwnerAdminRole } from "@/lib/authz";
import {
  buildMachineQuantityRows,
  buildMachineQuantitySourcesFromPlan,
  enrichMachineQuantityPlanRows,
  machineQuantityEvidenceReady,
  machineQuantityConfirmationKey,
  OPERATOR_DECLARATION_REASON,
  type MachineQuantityEvidenceFile,
  type MachineQuantityFilledItem,
  type MachineQuantityPlanRow,
} from "@/lib/machine-quantity-confirmation";
import { buildOperatorRouteAccessContext } from "@/lib/operator-route-access";
import { getSupabaseAdminClient, getSupabaseServerClient } from "@/lib/supabase-server";
import { readXyMachineLayout } from "@/lib/xy-vms-control";
import { compareFinalXyReadback,prepareFinalXyReadback,findFilledProductShortfalls,observedFinalStockPeaks,type FinalXySelection } from "@/lib/operator-xy-final-review";
import { strictSameOrigin } from "@/lib/request-origin";
import { operatorSelfReviewComplete } from "@/lib/operator-stop-readiness";
import { verifyMachineQuantityRowsAgainstXy } from "@/lib/xy-quantity-verification";

function clean(value: unknown) {
  return String(value ?? "").trim();
}

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clean(value));
}

function isMissingTable(error: unknown) {
  const row = error as { code?: unknown; message?: unknown } | null;
  const message = String(row?.message ?? "").toLowerCase();
  return row?.code === "PGRST205" || (message.includes("route_stop_quantity_confirmations") && message.includes("does not exist"));
}

function isMissingSlotAllocations(error: unknown) {
  const row = error as { code?: unknown; message?: unknown } | null;
  return row?.code === "42703" || row?.code === "PGRST204" || String(row?.message ?? "").includes("slot_allocations");
}

function isMissingEvidenceSchema(error: unknown) {
  const row = error as { code?: unknown; message?: unknown } | null;
  const message = String(row?.message ?? "");
  return (row?.code === "42703" || row?.code === "PGRST204")
    && ["verification_status", "evidence_files", "offline_reason", "submitted_at"].some((column) => message.includes(column));
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  const row = error as { message?: unknown; details?: unknown; hint?: unknown } | null;
  return clean(row?.message ?? row?.details ?? row?.hint) || "Unknown database error";
}

async function loadContext(routeId: string, stopId: string) {
  const accessToken = await getAuthAccessToken();
  const profile = await getCurrentProfile();
  const client = getSupabaseServerClient(accessToken);
  const admin = getSupabaseAdminClient();
  if (!accessToken || !profile) return { error: NextResponse.json({ success: false, code: "SESSION_EXPIRED", error: "Session expired. Please sign in again." }, { status: 401 }) };
  if (!client || !admin) return { error: NextResponse.json({ success: false, code: "NO_SUPABASE", error: "The protected database workflow is not available." }, { status: 500 }) };

  const [{ data: route, error: routeError }, { data: stop, error: stopError }] = await Promise.all([
    client.from("routes").select("id, operator_id, status").eq("id", routeId).maybeSingle(),
    client.from("route_stops").select("id, route_id, machine_id, status, arrived_at, machine:machines(vms_machine_id)").eq("id", stopId).maybeSingle(),
  ]);
  if (routeError || stopError) return { error: NextResponse.json({ success: false, code: "CONTEXT_LOAD_FAILED", error: errorMessage(routeError ?? stopError) }, { status: 500 }) };
  if (!route || !stop || stop.route_id !== routeId) return { error: NextResponse.json({ success: false, code: "STOP_NOT_FOUND", error: "Route stop was not found." }, { status: 404 }) };

  const routeAccessProfile = await buildOperatorRouteAccessContext(client, profile);
  if (!canAccessOperatorRoute(routeAccessProfile, route.operator_id)) {
    return { error: NextResponse.json({ success: false, code: "UNAUTHORIZED", error: "This route is not assigned to you." }, { status: 403 }) };
  }
  return { profile, client, admin, route, stop };
}

async function loadPlanRows(client: NonNullable<ReturnType<typeof getSupabaseAdminClient>>, stopId: string, machineId: string) {
  const result = await client
    .from("route_stop_items")
    .select("product_id, machine_slot_id, slot_code, planned_quantity, slot_allocations, product:products(name)")
    .eq("route_stop_id", stopId);
  let planRows: MachineQuantityPlanRow[];
  if (result.error && isMissingSlotAllocations(result.error)) {
    const fallback = await client
      .from("route_stop_items")
      .select("product_id, machine_slot_id, slot_code, planned_quantity, product:products(name)")
      .eq("route_stop_id", stopId);
    if (fallback.error) throw fallback.error;
    planRows = (fallback.data ?? []) as MachineQuantityPlanRow[];
  } else {
    if (result.error) throw result.error;
    planRows = (result.data ?? []) as MachineQuantityPlanRow[];
  }

  const { data: machineSlots, error: machineSlotsError } = await client
    .from("machine_slots")
    .select("id, product_id, slot_code")
    .eq("machine_id", machineId);
  if (machineSlotsError) throw machineSlotsError;
  // Keep original lane provenance BEFORE catalogue enrichment. A product-level
  // admin assignment must never become an "exact" XY lane just because we know
  // one catalogue lane that happens to carry the same product.
  const withLaneProvenance = planRows.map((plan) => {
    const allocations = Array.isArray(plan.slot_allocations) ? plan.slot_allocations : [];
    const hasExactAllocatedLanes = allocations.length > 0 && allocations.every((value) => {
      const allocation = value as { slot_code?: unknown; machine_slot_id?: unknown };
      return Boolean(clean(allocation?.slot_code) && clean(allocation?.machine_slot_id));
    });
    const hasExactSingleLane = Boolean(
      clean(plan.slot_code) && clean(plan.machine_slot_id)
      && !clean(plan.slot_code).includes(",")
    );
    return { ...plan, original_exact_lane: hasExactAllocatedLanes || hasExactSingleLane };
  });
  return enrichMachineQuantityPlanRows(withLaneProvenance, machineSlots ?? []);
}

const CONFIRMATION_SELECT = "id, confirmation_key, quantity_rows, verification_status, evidence_files, offline_reason, submitted_at, confirmed_at, resolved_at";

function normalizeEvidenceFiles(value: unknown, routeId: string, stopId: string, now: string): MachineQuantityEvidenceFile[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) return null;
  const files: MachineQuantityEvidenceFile[] = [];
  for (const rawFile of value) {
    const file = rawFile && typeof rawFile === "object" ? rawFile as Record<string, unknown> : {};
    const photoPath = clean(file.photoPath);
    const photoUrl = clean(file.photoUrl);
    if (!photoPath.startsWith(`${routeId}/${stopId}-`) || photoPath.includes("..") || photoPath.startsWith("storage-unavailable/")) return null;
    if (photoUrl && !photoUrl.startsWith("/api/storage/refill-photos/")) return null;
    files.push({
      photoUrl: photoUrl || null,
      photoPath,
      originalName: clean(file.originalName).slice(0, 200) || null,
      uploadedAt: now,
    });
  }
  return files;
}

function validateFilledItems(value: unknown) {
  if (!Array.isArray(value) || value.length > 500) return "Refill quantities are missing or invalid.";
  for (const [index, item] of value.entries()) {
    const row = item as MachineQuantityFilledItem;
    if (!isUuid(row?.productId)) return `Filled row ${index + 1} has an invalid product.`;
    const quantity = Number(row?.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 0) return `Filled row ${index + 1} must have a whole quantity of zero or more.`;

    if (row.slotQuantities !== undefined && row.slotQuantities !== null) {
      if (!Array.isArray(row.slotQuantities) || row.slotQuantities.length > 100) {
        return `Filled row ${index + 1} has invalid lane quantities.`;
      }
      const seen = new Set<string>();
      let slotTotal = 0;
      for (const [slotIndex, slot] of row.slotQuantities.entries()) {
        const machineSlotId = clean(slot?.machineSlotId);
        const slotCode = clean(slot?.slotCode);
        const slotQuantity = Number(slot?.quantity);
        if (!machineSlotId && !slotCode) return `Lane ${slotIndex + 1} on filled row ${index + 1} is missing its lane id.`;
        if (machineSlotId && !isUuid(machineSlotId)) return `Lane ${slotIndex + 1} on filled row ${index + 1} has an invalid lane id.`;
        if (!Number.isSafeInteger(slotQuantity) || slotQuantity < 0) return `Lane ${slotIndex + 1} on filled row ${index + 1} must have a whole quantity of zero or more.`;
        const key = machineSlotId || `slot:${slotCode}`;
        if (seen.has(key)) return `Filled row ${index + 1} contains the same lane more than once.`;
        seen.add(key);
        slotTotal += slotQuantity;
      }
      if (slotTotal !== quantity) return `Lane quantities on filled row ${index + 1} must add up to the filled product quantity.`;
    }
  }
  return null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; stopId: string }> },
) {
  const { id: routeId, stopId } = await params;
  if (!isRouteScopeId(routeId) || !isRouteScopeId(stopId)) return NextResponse.json({ success: false, code: "INVALID_ROUTE_SCOPE", error: "Invalid route or stop id." }, { status: 400 });
  const context = await loadContext(routeId, stopId);
  if ("error" in context) return context.error;

  const { data, error } = await context.admin
    .from("route_stop_quantity_confirmations")
    .select(CONFIRMATION_SELECT)
    .eq("route_stop_id", stopId)
    .maybeSingle();
  if (error && isMissingTable(error)) return NextResponse.json({ success: true, installed: false, confirmed: false, confirmation: null });
  if (error && isMissingEvidenceSchema(error)) return NextResponse.json({ success: true, installed: false, confirmed: false, confirmation: null });
  if (error) return NextResponse.json({ success: false, installed: true, code: "QUANTITY_CONFIRMATION_LOAD_FAILED", error: errorMessage(error) }, { status: 500 });
  return NextResponse.json({ success: true, installed: true, confirmed: Boolean(data?.confirmation_key && machineQuantityEvidenceReady(data?.verification_status)), confirmation: data ?? null });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; stopId: string }> },
) {
  if (!strictSameOrigin(request)) return NextResponse.json({success:false,error:"Cross-origin request denied."},{status:403});
  const { id: routeId, stopId } = await params;
  if (!isRouteScopeId(routeId) || !isRouteScopeId(stopId)) return NextResponse.json({ success: false, code: "INVALID_ROUTE_SCOPE", error: "Invalid route or stop id." }, { status: 400 });
  const context = await loadContext(routeId, stopId);
  if ("error" in context) return context.error;

  let payload: Record<string, unknown>;
  try {
    payload = await request.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ success: false, code: "INVALID_JSON", error: "Invalid machine quantity confirmation payload." }, { status: 400 });
  }

  try {
    const mode = clean(payload.mode);
    const now = new Date().toISOString();

    if (mode === "owner_resolved") {
      if (!isOwnerAdminRole(context.profile)) {
        return NextResponse.json({ success: false, code: "OWNER_REQUIRED", error: "Only an owner or admin can close a power-off machine update." }, { status: 403 });
      }
      const evidenceFiles = normalizeEvidenceFiles(payload.evidenceFiles, routeId, stopId, now);
      if (!evidenceFiles) return NextResponse.json({ success: false, code: "XY_SCREENSHOT_REQUIRED", error: "Upload one to four current XY inventory screenshots." }, { status: 400 });

      const { data: existing, error: existingError } = await context.admin
        .from("route_stop_quantity_confirmations")
        .select("id, verification_status")
        .eq("route_stop_id", stopId)
        .maybeSingle();
      if (existingError) throw existingError;
      if (!existing || existing.verification_status !== "offline_pending") {
        return NextResponse.json({ success: false, code: "OFFLINE_UPDATE_NOT_PENDING", error: "This machine does not have a pending power-off quantity update." }, { status: 409 });
      }

      const { data, error } = await context.admin
        .from("route_stop_quantity_confirmations")
        .update({
          verification_status: "owner_completed",
          evidence_files: evidenceFiles,
          offline_reason: null,
          resolved_at: now,
          resolved_by_user_id: context.profile.id,
          updated_at: now,
        })
        .eq("id", existing.id)
        .eq("verification_status", "offline_pending")
        .select(CONFIRMATION_SELECT)
        .single();
      if (error) throw error;
      revalidatePath("/dashboard");
      revalidatePath("/routes/quantity-updates");
      revalidatePath(`/routes/${routeId}`);
      return NextResponse.json({ success: true, installed: true, confirmed: true, confirmation: data });
    }

    if (["completed","reviewed","skipped","cancelled","canceled"].includes(clean(context.stop.status))) return NextResponse.json({success:false,error:"This stop is already closed."},{status:409});
    if (!["xy_api","machine_readback","xy_screenshot","machine_offline","sync_pending","review_exception","operator_declaration"].includes(mode)) {
      return NextResponse.json({ success: false, code: "INVALID_MODE", error: "Choose direct XY verification, XY screenshots, or machine power off." }, { status: 400 });
    }
    // The normal operator declaration requires every personal check; the stop
    // completion action independently validates and records the same declaration.
    if (mode === "operator_declaration" && !operatorSelfReviewComplete(payload.manualReview)) {
      return NextResponse.json({ success: false, code: "OPERATOR_SELF_REVIEW_REQUIRED", error: "Personally confirm every final work check before completing the visit." }, { status: 400 });
    }
    const filledItemsError = validateFilledItems(payload.filledItems);
    if (filledItemsError) return NextResponse.json({ success: false, code: "INVALID_FILLED_ITEMS", error: filledItemsError }, { status: 400 });

    const evidenceFiles = mode === "xy_screenshot" ? normalizeEvidenceFiles(payload.evidenceFiles, routeId, stopId, now) : [];
    if (mode === "xy_screenshot" && !evidenceFiles) {
      return NextResponse.json({ success: false, code: "XY_SCREENSHOT_REQUIRED", error: "Upload one to four current XY inventory screenshots." }, { status: 400 });
    }
    const offlineNote = clean(payload.offlineNote).slice(0, 500);
    if (mode !== "operator_declaration" && offlineNote === OPERATOR_DECLARATION_REASON) return NextResponse.json({success:false,error:"Reserved operator declaration reason."},{status:400});
    if(mode==="review_exception"&&offlineNote.length<10)return NextResponse.json({success:false,code:"XY_EXCEPTION_REASON_REQUIRED",error:"Explain why final XY verification cannot be completed (at least 10 characters)."},{status:400});
    // Reuse unverified evidence status without claiming an outage or an XY match.
    const offlineReason = mode === "operator_declaration"
      ? OPERATOR_DECLARATION_REASON
      : mode === "review_exception"
      ? offlineNote
      : mode === "machine_offline"
      ? offlineNote || "Machine has no electricity."
      : mode === "sync_pending"
        ? offlineNote || "XY sync pending — actual refill totals saved; machine status and lane sync require verification."
        : null;
    const planRows = await loadPlanRows(context.admin, stopId, context.stop.machine_id);
    const sources = buildMachineQuantitySourcesFromPlan(planRows, payload.filledItems as MachineQuantityFilledItem[]);
    const rows = buildMachineQuantityRows(sources);
    const confirmationKey = machineQuantityConfirmationKey(rows);

    // Legacy offline/screenshot claims still require unavailable or incomplete XY.
    // Explicit review_exception is a documented management handoff, not verification.
    // Keep independent refill-accounting checks below for every mode.
    if(mode==="sync_pending"||mode==="machine_offline"||mode==="xy_screenshot"){
      const relation=Array.isArray(context.stop.machine)?context.stop.machine[0]:context.stop.machine;
      const machineId=clean(relation?.vms_machine_id);
      if(machineId){
        let live:Awaited<ReturnType<typeof readXyMachineLayout>>|null=null;
        try{live=await readXyMachineLayout(machineId);}catch{/* Genuine vendor unavailability retains the existing pending path. */}
        if(live){
          const [expected,hidden]=await Promise.all([
            context.admin.from("latest_vms_stock_by_slot").select("slot_code").eq("machine_id",context.stop.machine_id),
            context.admin.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",context.stop.machine_id)
          ]);
          if(expected.error||hidden.error)return NextResponse.json({success:false,error:"Could not check machine coverage. Retry before completion."},{status:503});
          const prepared=prepareFinalXyReadback(live,(expected.data??[]).map(row=>clean(row.slot_code)),(hidden.data??[]).map(row=>clean(row.slot_code)),context.stop.machine_id);
          if(prepared.rows.length&&!prepared.problems.length){
            const vendorIds=prepared.rows.flatMap(row=>row.vmsProductId?[row.vmsProductId]:[]);
            const {data:mappings,error:mappingError}=await context.admin.from("vms_product_mappings").select("product_id,vms_product_id").eq("match_status","confirmed").in("vms_product_id",vendorIds);
            if(mappingError)return NextResponse.json({success:false,error:"Could not check product mapping."},{status:503});
            const byVendor=new Map((mappings??[]).map(row=>[clean(row.vms_product_id),clean(row.product_id)]));
            const shortfalls=findFilledProductShortfalls((payload.filledItems as MachineQuantityFilledItem[]).map(row=>({productId:clean(row.productId),quantity:Number(row.quantity)})),prepared.rows.map(row=>({productId:row.vmsProductId?byVendor.get(row.vmsProductId)||null:null,currentQty:row.currentQty})));
            if(shortfalls.length)return NextResponse.json({success:false,code:"XY_FILLED_PRODUCT_CORRECTION_REQUIRED",error:"XY is responding. Identify and correct the actual selections of the missing filled products before completing the stop.",shortfalls},{status:409});
            return NextResponse.json({success:false,code:"XY_ONLINE_REVIEW_REQUIRED",error:"XY is responding with a complete layout. Read and confirm the final machine review instead of recording an offline exception."},{status:409});
          }
        }
      }
    }
    let finalReadback: FinalXySelection[]|null=null;
    if(mode==="machine_readback"){
      const machineRelation=Array.isArray(context.stop.machine)?context.stop.machine[0]:context.stop.machine;
      const vmsMachineId=clean(machineRelation?.vms_machine_id);
      if(!vmsMachineId)return NextResponse.json({success:false,error:"XY machine mapping unavailable."},{status:409});
      const [{data:hidden,error:hiddenError},{data:expected,error:expectedError},{data:pending,error:pendingError},{data:relabels,error:relabelError}]=await Promise.all([
        context.admin.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",context.stop.machine_id),
        context.admin.from("latest_vms_stock_by_slot").select("slot_code").eq("machine_id",context.stop.machine_id),
        context.admin.from("xy_stop_quantity_syncs").select("id").eq("machine_id",context.stop.machine_id).eq("status","pending").limit(1),
        context.admin.from("xy_pending_slot_changes").select("id").eq("machine_id",context.stop.machine_id).eq("status","pending").limit(1)
      ]);
      if(hiddenError||expectedError||pendingError||relabelError)return NextResponse.json({success:false,error:"Could not verify selection coverage or pending XY edits."},{status:503});
      if(pending?.length||relabels?.length)return NextResponse.json({success:false,error:"Machine has pending XY edits. Wait for them to settle or record an unresolved exception."},{status:409});
      let layout;
      try{layout=await readXyMachineLayout(vmsMachineId);}catch{return NextResponse.json({success:false,code:"XY_LIVE_UNAVAILABLE",error:"XY unavailable. Recheck or record an unresolved exception."},{status:503});}
      const prepared=prepareFinalXyReadback(layout,(expected??[]).map(row=>clean(row.slot_code)),(hidden??[]).map(row=>clean(row.slot_code)), context.stop.machine_id);
      const result=compareFinalXyReadback(payload.reviewedSelections,prepared.rows,prepared.expectedCodes);
      if(prepared.problems.length)return NextResponse.json({success:false,code:"XY_QUANTITY_MISMATCH",error:"Machine selection coverage is incomplete. Recheck the current machine.",mismatches:prepared.problems},{status:409});
      if(!result.verified)return NextResponse.json({success:false,code:"XY_QUANTITY_MISMATCH",error:"Machine selections changed or are incomplete. Read the final machine again before leaving.",mismatches:result.problems},{status:409});
      // Verify that the products actually reported as filled still exist in the current machine layout.
      // Slot positions are intentionally NOT taken from the original route plan.
      const filledIds=new Set((payload.filledItems as MachineQuantityFilledItem[]).filter(row=>Number(row.quantity)>0).map(row=>clean(row.productId)));
      const vendorIds=result.rows.map(row=>row.vmsProductId).filter((id):id is string=>Boolean(id));
      if(filledIds.size){
        if(!vendorIds.length)return NextResponse.json({success:false,error:"No mapped sellable products in the final machine read."},{status:409});
        const {data:mappings,error:mappingError}=await context.admin.from("vms_product_mappings").select("product_id,vms_product_id").eq("match_status","confirmed").in("vms_product_id",vendorIds);
        if(mappingError)return NextResponse.json({success:false,error:"Could not verify filled product identities."},{status:503});
        const byVendor=new Map((mappings??[]).map(row=>[clean(row.vms_product_id),clean(row.product_id)]));
        const mappedRows=result.rows.map(row=>({...row,productId:row.vmsProductId?byVendor.get(row.vmsProductId)||null:null}));
        const readAt=new Date().toISOString();
        const history=context.stop.arrived_at?await context.admin.from("vms_stock_snapshots").select("captured_at,slot_code,vms_product_id,current_qty,capacity").eq("machine_id",context.stop.machine_id).gte("captured_at",context.stop.arrived_at).lte("captured_at",readAt).order("captured_at",{ascending:false}).limit(1000):{data:[],error:null};
        const peaks=observedFinalStockPeaks(mappedRows,history.error?[]:history.data??[],context.stop.arrived_at,readAt);
        const shortfalls=findFilledProductShortfalls((payload.filledItems as MachineQuantityFilledItem[]).map(row=>({productId:clean(row.productId),quantity:Number(row.quantity)})),mappedRows,peaks);
        if(shortfalls.length)return NextResponse.json({success:false,code:"XY_FILLED_PRODUCT_SHORTFALL",error:"XY has fewer units than the recorded refill for one or more products. Check the machine or record a documented exception.",shortfalls},{status:409});
      }
      finalReadback=result.rows;
    }
    if(mode==="xy_api"){
      const missingOriginalAssignments = planRows.filter((plan: MachineQuantityPlanRow & { original_exact_lane?: boolean }) => (
        plan.original_exact_lane !== true
        && (payload.filledItems as MachineQuantityFilledItem[]).some((item) => (
          clean(item.productId) === clean(plan.product_id) && Number(item.quantity ?? 0) > 0
        ))
      ));
      if (missingOriginalAssignments.length) {
        return NextResponse.json({
          success: false, installed: true, code: "XY_LANE_ASSIGNMENT_REQUIRED",
          error: "This route was created with product totals but without exact XY lane assignments. Snacky cannot safely write those totals into guessed lanes. Update the real machine lanes and upload current XY inventory screenshots as evidence.",
        }, { status: 409 });
      }
      const machineRelation=Array.isArray(context.stop.machine)?context.stop.machine[0]:context.stop.machine;
      const vmsMachineId=clean(machineRelation?.vms_machine_id);
      if(!vmsMachineId){
        return NextResponse.json({success:false,installed:true,code:"XY_MACHINE_ID_MISSING",error:"This machine is not connected to an XY machine id. Use screenshot evidence instead."},{status:409});
      }

      let liveLayout;
      try{
        liveLayout=await readXyMachineLayout(vmsMachineId);
      }catch{
        return NextResponse.json({success:false,installed:true,code:"XY_LIVE_UNAVAILABLE",error:"Could not read the machine from XY right now. Wait and retry, upload screenshots, or use the power-off option."},{status:503});
      }

      // Legacy exact-lane verification is read-only. Do not write an old route plan into a machine.
      const vendorIds=liveLayout.map(slot=>clean(slot.vmsProductId)).filter(Boolean);
      const {data:mappings,error:mappingError}=await context.admin.from("vms_product_mappings").select("product_id,vms_product_id").eq("match_status","confirmed").in("vms_product_id",vendorIds);
      if(mappingError)return NextResponse.json({success:false,error:"Could not verify product mappings."},{status:503});
      const byVendor=new Map((mappings??[]).map(row=>[clean(row.vms_product_id),clean(row.product_id)]));
      const liveBySlot=new Map(liveLayout.map(slot=>[clean(slot.slotCode),slot]));
      if(rows.some(row=>byVendor.get(clean(liveBySlot.get(clean(row.slotCode))?.vmsProductId))!==row.productId)){
        return NextResponse.json({success:false,code:"XY_PRODUCT_MISMATCH",error:"Product positions changed. Use the final machine review instead."},{status:409});
      }
      const verification=verifyMachineQuantityRowsAgainstXy(rows,liveLayout);

      if(!verification.verified){
        return NextResponse.json({
          success:false,installed:true,code:"XY_QUANTITY_MISMATCH",
          error:"The live machine does not match the expected quantities. Update the physical machine and recheck; no old quantities were written.",
          mismatches:verification.mismatches,
        },{status:409});
      }
    }

    // A fresh XY readback must also agree with the physical refill accounting.
    // Verifying the final display alone is not proof of a zero refill. In
    // particular, empty accounting rows must not bypass this check.
    const { data: zeroFillConflicts, error: zeroFillError } = await context.admin.rpc(
      "snacky_xy_zero_fill_conflicts_v1",
      {
        p_stop_id: stopId,
        p_fills: (payload.filledItems as MachineQuantityFilledItem[]).map((item) => ({
          product_id: clean(item.productId),
          quantity: Number(item.quantity),
        })),
        p_live_readback: finalReadback,
        p_as_of: now,
      },
    );
    if (zeroFillError) {
      return NextResponse.json({
        success: false, code: "XY_REFILL_ACCOUNTING_CHECK_UNAVAILABLE",
        error: "Could not verify zero-fill accounting. Retry before completing this stop.",
      }, { status: 503 });
    }
    if (Array.isArray(zeroFillConflicts) && zeroFillConflicts.length > 0) {
      const names = zeroFillConflicts.map((row) => String(row.product_name ?? "")).filter(Boolean).join(", ");
      return NextResponse.json({
        success: false, code: "XY_ZERO_FILL_CONFLICT",
        error: "XY shows increased stock for products entered as zero-filled: " + names
          + ". Correct the actual refill quantities, or ask management to reconcile the discrepancy. Do not count filled items as returns.",
        conflicts: zeroFillConflicts,
      }, { status: 409 });
    }

    const record = {
      route_id: routeId,
      route_stop_id: stopId,
      machine_id: context.stop.machine_id,
      operator_id: context.route.operator_id ?? context.profile.team_member_id ?? null,
      // Preserve the existing refill-accounting rows and confirmation key. Store readback
      // as separate metadata within the existing JSON evidence (not as a refill movement).
      quantity_rows: finalReadback && rows.length ? rows.map((row,index)=>index===0?{...row,finalMachineReadback:{verifiedAt:now,selections:finalReadback}}:row) : rows,
      confirmation_key: confirmationKey,
      verification_status: (mode === "xy_api" || mode === "machine_readback") ? "xy_api_verified" : mode === "xy_screenshot" ? "xy_screenshot_saved" : "offline_pending",
      evidence_files: evidenceFiles,
      ...((mode==="review_exception" || mode==="operator_declaration")?{auto_sync_eligible:false}:{}),
      offline_reason: offlineReason,
      submitted_at: now,
      confirmed_at: now,
      created_by_user_id: context.profile.id,
      resolved_at: null,
      resolved_by_user_id: null,
      updated_at: now,
    };
    const { data, error } = await context.admin
      .from("route_stop_quantity_confirmations")
      .upsert(record, { onConflict: "route_stop_id" })
      .select(CONFIRMATION_SELECT)
      .single();
    if (error && isMissingTable(error)) return NextResponse.json({ success: false, installed: false, code: "QUANTITY_CONFIRMATION_SETUP_REQUIRED", error: "Apply the machine quantity confirmation migration before enforcing this check." }, { status: 503 });
    if (error && isMissingEvidenceSchema(error)) return NextResponse.json({ success: false, installed: false, code: "QUANTITY_CONFIRMATION_SETUP_REQUIRED", error: "Apply the machine quantity evidence migration before enforcing this check." }, { status: 503 });
    if (error) throw error;

    revalidatePath("/dashboard");
    revalidatePath("/routes/quantity-updates");
    revalidatePath(`/operator/routes/${routeId}`);
    revalidatePath(`/operator/routes/${routeId}/stops/${stopId}`);
    revalidatePath(`/routes/${routeId}`);
    return NextResponse.json({ success: true, installed: true, confirmed: machineQuantityEvidenceReady(data?.verification_status), confirmation: data });
  } catch (error) {
    return NextResponse.json({ success: false, installed: true, code: "QUANTITY_CONFIRMATION_SAVE_FAILED", error: errorMessage(error) }, { status: 500 });
  }
}
