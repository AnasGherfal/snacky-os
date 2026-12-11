import { NextResponse } from "next/server";
import { getAuthAccessToken, getCurrentProfile } from "@/lib/auth";
import { canAccessOperatorRoute } from "@/lib/authz";
import { buildOperatorRouteAccessContext } from "@/lib/operator-route-access";
import { getSupabaseAdminClient, getSupabaseServerClient } from "@/lib/supabase-server";
import { readXyMachineLayout } from "@/lib/xy-vms-control";
import { prepareFinalXyReadback, observedFinalStockPeaks } from "@/lib/operator-xy-final-review";
import { buildXyLayoutEvidence, hasXyAssignedProduct, xyEvidenceCode, type XyLayoutEvidence } from "@/lib/xy-layout-evidence";

const clean = (value: unknown) => String(value ?? "").trim();

/** Fresh direct XY read, NOT the last imported VMS inventory snapshot.
 * Failure is reported explicitly so the phone never labels cached data "Live".
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; stopId: string }> },
) {
  const { id: routeId, stopId } = await params;
  const token = await getAuthAccessToken();
  const profile = await getCurrentProfile();
  const client = getSupabaseServerClient(token);
  if (!client || !profile || !token) return NextResponse.json({ error: "Sign in again." }, { status: 401 });

  const [{ data: route, error: routeError }, { data: stop, error: stopError }] = await Promise.all([
    client.from("routes").select("id,operator_id").eq("id", routeId).maybeSingle(),
    client.from("route_stops").select("id,route_id,machine_id,arrived_at").eq("id", stopId).maybeSingle(),
  ]);
  if (routeError || stopError) return NextResponse.json({ error: "Could not check route access." }, { status: 500 });
  if (!route || !stop || stop.route_id !== routeId) return NextResponse.json({ error: "Stop not found." }, { status: 404 });
  const access = await buildOperatorRouteAccessContext(client, profile);
  if (!canAccessOperatorRoute(access, route.operator_id)) {
    return NextResponse.json({ error: "This route is not assigned to you." }, { status: 403 });
  }

  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Machine live-read service is unavailable." }, { status: 500 });
  const [{ data: machine, error: machineError }, { data: hidden, error: hiddenError }, { data: expected, error: expectedError }, { data: configured, error: configuredError }] = await Promise.all([
    admin.from("machines").select("id,vms_machine_id").eq("id", stop.machine_id).maybeSingle(),
    admin.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id", stop.machine_id),
    admin.from("latest_vms_stock_by_slot").select("slot_code").eq("machine_id", stop.machine_id),
    admin.from("machine_slots").select("slot_code").eq("machine_id", stop.machine_id).eq("active", true),
  ]);
  if (machineError || hiddenError || expectedError || configuredError || !machine?.vms_machine_id) {
    return NextResponse.json({ error: "XY machine mapping unavailable." }, { status: 503 });
  }

  try {
    const slots = await readXyMachineLayout(String(machine.vms_machine_id));
    const readAt = new Date().toISOString();
    if (!slots.length) throw new Error("XY returned no selections.");
    const hiddenCodes = new Set((hidden ?? []).map((row: any) => xyEvidenceCode(row.slot_code)).filter(Boolean));
    const expectedCodes = [...new Set([...(expected ?? []), ...(configured ?? [])].map((row) => xyEvidenceCode(row.slot_code)).filter((code):code is string => code!==null&&!hiddenCodes.has(code)))];
    // Look up actual successful shipments, including lanes not returned by XY at all.
    // Exclude only codes positively assigned now or explicitly recorded absent.
    // Return only lane and date, never transaction or customer details.
    const assignedCodes = slots.filter(slot=>hasXyAssignedProduct(slot.vmsProductId)).map(slot=>xyEvidenceCode(slot.slotCode));
    const excluded = [...new Set([...assignedCodes,...hiddenCodes].filter((code):code is string=>code!==null).flatMap(code=>[code,String(Number(code)),String(Number(code)).padStart(2,"0"),String(Number(code)).padStart(4,"0")]))];
    let shipmentLookup: XyLayoutEvidence["shipmentLookup"] = "not_needed";
    let shipments: {slotCode: unknown; date: unknown}[] = [];
    try {
      let historyQuery = admin.from("vms_transactions_raw")
        .select("lane:raw_row->>cargo_lane_number,business_date")
        .eq("mapped_machine_id", stop.machine_id)
        .eq("raw_row->>shipping_status", "Goods Shipped");
      if(excluded.length)historyQuery=historyQuery.not("raw_row->>cargo_lane_number","in",`(${excluded.join(",")})`);
      const history=await historyQuery.order("business_date",{ascending:false}).limit(1000);
      shipmentLookup=history.error?"unavailable":(history.data?.length??0)>=1000?"limited":"complete";
      if(!history.error)shipments=(history.data??[]).map((row:any)=>({slotCode:row.lane,date:row.business_date}));
    }catch{shipmentLookup="unavailable";}
    const finalReview = prepareFinalXyReadback(slots, expectedCodes, (hidden ?? []).map(row=>clean(row.slot_code)), stop.machine_id);
    const ignoredFinalCodes = new Set(finalReview.ignoredCodes);
    const layoutEvidence = buildXyLayoutEvidence(slots, expectedCodes, [...hiddenCodes].filter((code): code is string => code !== null), shipments, shipmentLookup);
    const productIds = Array.from(new Set(slots.map((slot) => clean(slot.vmsProductId)).filter(Boolean)));
    const { data: mappings, error: mappingError } = await admin
      .from("vms_product_mappings")
      .select("vms_product_id,product_id,snacky_product_name")
      .eq("match_status", "confirmed")
      .not("product_id", "is", null)
      .in("vms_product_id", productIds);
    if (mappingError) {
      console.warn("[operator:live-xy] Product mapping unavailable", mappingError);
      return NextResponse.json({ok:false,error:"XY product mapping unavailable. Retry the read."},{status:503});
    }
    const mappingByCode = new Map(
      (mappings ?? []).map((row: any) => [clean(row.vms_product_id), row]),
    );
    // Send the actual mapped product photograph alongside the fresh XY lane.
    // Image URLs are public catalog fields only; the route remains operator-
    // authorized and no private inventory or price writes occur here.
    const mappedProductIds = Array.from(new Set(
      (mappings ?? []).map((row: any) => clean(row.product_id)).filter(Boolean),
    ));
    const { data: matchingProducts, error: productsError } = mappedProductIds.length
      ? await admin.from("products").select("id,image_url").in("id", mappedProductIds)
      : { data: [], error: null };
    if (productsError) console.warn("[operator:live-xy] Product photos unavailable", productsError);
    const imageByProductId = new Map(
      (matchingProducts ?? []).map((product: any) => [clean(product.id), clean(product.image_url) || null]),
    );

    const history = stop.arrived_at ? await admin.from("vms_stock_snapshots")
      .select("captured_at,slot_code,vms_product_id,current_qty,capacity").eq("machine_id",stop.machine_id)
      .gte("captured_at",stop.arrived_at).lte("captured_at",readAt).order("captured_at",{ascending:false}).limit(1000) : {data:[],error:null};
    const observedPeaks = observedFinalStockPeaks(finalReview.rows.map(row=>({...row,productId:mappingByCode.get(clean(row.vmsProductId))?.product_id??null})),history.error?[]:history.data??[],stop.arrived_at,readAt);
    return NextResponse.json({
      ok: true,
      source: "xy_live",
      fetchedAt: readAt,
      observedPeaks,
      expectedCodes,
      finalReview,
      layoutEvidence,
      slots: slots.filter((slot) => !hiddenCodes.has(xyEvidenceCode(slot.slotCode)) && !ignoredFinalCodes.has(xyEvidenceCode(slot.slotCode) ?? "")).map((slot) => {
        const mapping = mappingByCode.get(clean(slot.vmsProductId));
        return {
          slotCode: slot.slotCode,
          vmsProductId: slot.vmsProductId,
          productId: mapping?.product_id ?? null,
          mappingStatus: mappingError ? "unavailable" : mapping?.product_id ? "confirmed" : "unmapped",
          productName: clean(slot.productName) || clean(mapping?.snacky_product_name) || clean(slot.vmsProductId) || "Unknown XY product",
          imageUrl: imageByProductId.get(clean(mapping?.product_id)) || clean(slot.imageUrl) || null,
          currentQty: slot.currentQty,
          capacity: slot.capacity,
          priceLyd: slot.priceLyd,
        };
      }),
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    console.warn("[operator:live-xy] Vendor read failed", {
      routeId, stopId, error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({
      ok: false, source: "cached_import",
      error: "XY could not be reached right now. Shown values are from the last imported snapshot, NOT live XY.",
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
