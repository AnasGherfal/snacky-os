import {NextResponse} from "next/server";
import {getAuthAccessToken,getCurrentProfile} from "@/lib/auth";
import {canAccessOperatorRoute} from "@/lib/authz";
import {buildOperatorRouteAccessContext} from "@/lib/operator-route-access";
import {getSupabaseAdminClient,getSupabaseServerClient} from "@/lib/supabase-server";
import {readXyMachineLayout} from "@/lib/xy-vms-control";
import {buildMorningPickupRecommendations,morningPickupAllowed,morningSlotCode,type MorningLine,type MorningMachine,type MorningSlot,type MorningBaseline} from "@/lib/morning-pickup-refresh";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export const maxDuration=60;
const json=(body:Record<string,unknown>,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store, max-age=0"}});
const clean=(v:unknown)=>String(v??"").trim();
const uuid=(v:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const placeholder=(v:unknown)=>["","0","0000","null","undefined"].includes(clean(v).toLowerCase());
const skipped=(reason:string)=>json({ok:true,eligible:false,reason,recommendations:[]});
/** A fresh, read-only proposal. The ordinary pickup confirmation remains the
 * only authority that saves picked quantities and deducts warehouse stock. */
export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
 const {id:routeId}=await params;
 const token=await getAuthAccessToken(),profile=await getCurrentProfile(),client=getSupabaseServerClient(token);
 if(!uuid(routeId))return json({ok:false,error:"Invalid route."},400);
 if(!token||!profile||profile.active_status!=="active"||!client)return json({ok:false,error:"Sign in again."},401);
 const {data:route,error:routeError}=await client.from("routes").select("id,operator_id,status").eq("id",routeId).maybeSingle();
 if(routeError)return json({ok:false,error:"Could not load route."},503);
 if(!route)return json({ok:false,error:"Route not found."},404);
 if(!canAccessOperatorRoute(await buildOperatorRouteAccessContext(client,profile),route.operator_id))return json({ok:false,error:"Route is not assigned to you."},403);
 if(!route.operator_id||!["assigned","in_progress"].includes(String(route.status)))return skipped("route_not_eligible");
 const db=getSupabaseAdminClient();
 if(!db)return json({ok:false,error:"Refresh unavailable."},503);
 try{
  const [stopsResult,itemsResult,stockResult,movementResult,batchesResult,checklistResult]=await Promise.all([
   db.from("route_stops").select("id,machine_id,status,stop_order").eq("route_id",routeId).order("stop_order").limit(13),
   db.from("route_stop_items").select("id,route_stop_id,machine_id,product_id,planned_quantity,picked_quantity,filled_quantity,returned_quantity,is_checked,slot_allocations,source,created_at,updated_at").eq("route_id",routeId).limit(501),
   db.from("route_stock_lines").select("id").eq("route_id",routeId).or("picked_qty.gt.0,returned_qty.gt.0").limit(1),
   db.from("inventory_movements").select("id").eq("related_route_id",routeId).eq("reason","storage_to_operator_bag").limit(1),
   db.from("route_pickup_batches").select("id").eq("route_id",routeId).is("returned_to_assigned_at",null).or("prepared_at.not.is.null,confirmed_at.not.is.null,storage_deducted.eq.true").limit(1),
   db.from("route_pick_list_items").select("id").eq("route_id",routeId).eq("is_active",true).or("is_checked.eq.true,picked_qty.gt.0").limit(1)
  ]);
  if([stopsResult,itemsResult,stockResult,movementResult,batchesResult,checklistResult].some(r=>r.error))return json({ok:false,error:"Could not verify pickup safety. Original plan retained."},503);
  const stops=stopsResult.data??[],items=itemsResult.data??[];
  if(stops.length>12||items.length>500)return skipped("route_too_large");
  if(!morningPickupAllowed({status:String(route.status),assigned:Boolean(route.operator_id),stopStatuses:stops.map(s=>String(s.status)),hasPickup:Boolean(stockResult.data?.length||movementResult.data?.length||items.some(row=>Number(row.picked_quantity??0)>0||Number(row.filled_quantity??0)>0||Number(row.returned_quantity??0)>0)),hasPrepared:Boolean(batchesResult.data?.length),hasChecklist:Boolean(checklistResult.data?.length||items.some(row=>row.is_checked===true))}))return skipped("pickup_already_started");
  const stopById=new Map(stops.map(s=>[String(s.id),s]));
  const lines:MorningLine[]=items.filter(row=>Number(row.planned_quantity)>0).map(row=>({
   id:String(row.id),stopId:String(row.route_stop_id),machineId:String(row.machine_id),productId:String(row.product_id),
   plannedQty:Number(row.planned_quantity),planAt:row.updated_at??row.created_at??null,allocations:row.slot_allocations,source:row.source,
   stopOrder:Number(stopById.get(String(row.route_stop_id))?.stop_order??999)
  }));
  if(!lines.length||lines.some(line=>String(stopById.get(line.stopId)?.machine_id??"")!==line.machineId||!Number.isSafeInteger(line.plannedQty)))return skipped("invalid_or_empty_plan");
  const machineIds=[...new Set(lines.map(line=>line.machineId))],productIds=[...new Set(lines.map(line=>line.productId))];
  const [machinesResult,hiddenResult,expectedResult,storageLocations,pendingRelabels,pendingQuantities,productsResult]=await Promise.all([
   db.from("machines").select("id,vms_machine_id").in("id",machineIds),
   db.from("xy_hidden_machine_selections").select("machine_id,slot_code").in("machine_id",machineIds).limit(1000),
   db.from("latest_vms_stock_by_slot").select("machine_id,slot_code").in("machine_id",machineIds).limit(1000),
   db.from("storage_locations").select("id").eq("active",true).in("location_type",["main_storage","vehicle","temporary","other"]),
   db.from("xy_pending_slot_changes").select("machine_id").in("machine_id",machineIds).eq("status","pending").limit(1000),
   db.from("xy_stop_quantity_syncs").select("machine_id").in("machine_id",machineIds).eq("status","pending").limit(1000),
   db.from("products").select("id,active").in("id",productIds).limit(501)
  ]);
  if([machinesResult,hiddenResult,expectedResult,storageLocations,pendingRelabels,pendingQuantities,productsResult].some(r=>r.error))return json({ok:false,error:"Machine or warehouse data unavailable. Original plan retained."},503);
  if((hiddenResult.data??[]).length>=1000||(expectedResult.data??[]).length>=1000||(pendingRelabels.data??[]).length>=1000||(pendingQuantities.data??[]).length>=1000)return skipped("incomplete_machine_data");
  const activeProducts=new Set((productsResult.data??[]).filter(p=>p.active===true).map(p=>String(p.id)));
  if(productIds.some(id=>!activeProducts.has(id)))return skipped("inactive_or_unknown_products");
  const locationIds=(storageLocations.data??[]).map(row=>String(row.id));
  if(!locationIds.length)return skipped("no_active_storage");
  const {data:stockRows,count:warehouseCount,error:warehouseError}=await db.from("current_inventory_by_location").select("product_id,quantity_on_hand",{count:"exact"}).eq("location_type","storage").in("location_id",locationIds).in("product_id",productIds).limit(1000);
  if(warehouseError||!stockRows||warehouseCount===null||stockRows.length!==warehouseCount)return json({ok:false,error:"Could not verify warehouse availability. Original plan retained."},503);
  const warehouse=new Map<string,number>();
  for(const row of stockRows){const qty=Number(row.quantity_on_hand);if(row.quantity_on_hand===null||row.quantity_on_hand===undefined||!Number.isSafeInteger(qty))return skipped("invalid_warehouse_quantity");const id=String(row.product_id);warehouse.set(id,(warehouse.get(id)??0)+qty);}
  for(const [id,qty] of warehouse)warehouse.set(id,Math.max(0,qty));
  const blocked=new Set([...(pendingRelabels.data??[]),...(pendingQuantities.data??[])].map(row=>String(row.machine_id)));
  const machineMap=new Map<string,MorningMachine>();
  const machineVendor=new Map((machinesResult.data??[]).map(row=>[String(row.id),clean(row.vms_machine_id)]));
  const hiddenByMachine=new Map(machineIds.map(id=>[id,new Set((hiddenResult.data??[]).filter(row=>String(row.machine_id)===id).map(row=>morningSlotCode(row.slot_code)).filter((code):code is string=>Boolean(code)))]));
  async function historicalBaseline(machineId:string,hidden:Set<string|null>,resolve:(id:string)=>string|null):Promise<MorningBaseline|null>{
   const manual=lines.filter(line=>line.machineId===machineId&&line.source!=="manual_admin_assignment"&&(!Array.isArray(line.allocations)||!line.allocations.length));
   if(!manual.length)return null;
   const anchors=manual.map(line=>Date.parse(line.planAt??"")).filter(Number.isFinite);
   if(anchors.length!==manual.length)return null;
   const anchor=Math.min(...anchors);
   const {data:prior,error:priorError}=await db!.from("vms_stock_snapshots").select("import_batch_id,captured_at").eq("machine_id",machineId).eq("source_provider","xy").eq("import_row_status","imported").lte("captured_at",new Date(anchor).toISOString()).gte("captured_at",new Date(anchor-2*60*60*1000).toISOString()).not("import_batch_id","is",null).order("captured_at",{ascending:false}).limit(1).maybeSingle();
   if(priorError||!prior?.import_batch_id)return null;
   const {data:batch,error:batchError}=await db!.from("vms_import_batches").select("id,status,is_active,deleted_at").eq("id",prior.import_batch_id).maybeSingle();
   // Older valid batches may be inactive after a new import; deleted or incomplete ones cannot be used.
   if(batchError||!batch||batch.deleted_at||!["imported","imported_with_warnings"].includes(String(batch.status)))return null;
   const {data:rows,error}=await db!.from("vms_stock_snapshots").select("slot_code,product_id,vms_product_id,current_qty,capacity,captured_at,metadata").eq("machine_id",machineId).eq("import_batch_id",prior.import_batch_id).eq("source_provider","xy").eq("import_row_status","imported").limit(250);
   if(error||!rows?.length||rows.length>=250)return null;
   const visible=rows.filter(row=>!hidden.has(morningSlotCode(row.slot_code)));
   if(visible.some(row=>row.captured_at!==prior.captured_at||(row.metadata as {freshness?:string}|null)?.freshness==="stale_verified_fallback"||!row.product_id||resolve(clean(row.vms_product_id))!==String(row.product_id)))return null;
   return {capturedAt:String(prior.captured_at),slots:visible.map(row=>({slotCode:clean(row.slot_code),productId:String(row.product_id),vmsProductId:clean(row.vms_product_id),currentQty:row.current_qty,capacity:row.capacity}))};
  }
  async function readMachine(id:string){
   const hidden=hiddenByMachine.get(id)??new Set<string|null>();
   const expectedCodes=(expectedResult.data??[]).filter(row=>String(row.machine_id)===id).map(row=>morningSlotCode(row.slot_code)).filter((code):code is string=>Boolean(code)&&!hidden.has(code));
   const fallback:MorningMachine={slots:[],expectedCodes,blocked:true};
   if(blocked.has(id)||!machineVendor.get(id)){machineMap.set(id,fallback);return;}
   try{
    const raw=await readXyMachineLayout(machineVendor.get(id)!);
    const readAt=new Date().toISOString();
    const visible=raw.filter(slot=>!hidden.has(morningSlotCode(slot.slotCode)));
    const vendorIds=[...new Set(visible.map(s=>clean(s.vmsProductId)).filter(id=>!placeholder(id)))];
    if(!visible.length||visible.length>120||!vendorIds.length){machineMap.set(id,fallback);return;}
    const {data:mappings,error}=await db!.from("vms_product_mappings").select("vms_product_id,product_id").in("vms_product_id",vendorIds).limit(1000);
    if(error||(mappings??[]).length>=1000){machineMap.set(id,fallback);return;}
    const mapped=new Map<string,Set<string>>();
    for(const m of mappings??[]){const key=clean(m.vms_product_id),product=clean(m.product_id);if(product){const set=mapped.get(key)??new Set<string>();set.add(product);mapped.set(key,set);}}
    const resolve=(id:string)=>{const set=mapped.get(id);return set?.size===1?[...set][0]:null;};
    const slots:MorningSlot[]=visible.map(s=>({slotCode:s.slotCode,vmsProductId:placeholder(s.vmsProductId)?null:clean(s.vmsProductId),productId:resolve(clean(s.vmsProductId)),currentQty:s.currentQty,capacity:s.capacity}));
    const baseline=await historicalBaseline(id,hidden,resolve);
    machineMap.set(id,{slots,expectedCodes,baseline,readAt});
   }catch{machineMap.set(id,fallback);}
  }
  // Limit concurrency against the vendor; one direct layout read per machine.
  for(let offset=0;offset<machineIds.length;offset+=4)await Promise.all(machineIds.slice(offset,offset+4).map(readMachine));
  // Recheck route identity/history after waiting for XY. This endpoint never
  // changes persisted plan rows, so a race cannot change warehouse custody.
  const [latest,latestItems,recentBatch,latestRoute,recentChecklist,recentMovement]=await Promise.all([
   db.from("route_stops").select("id,machine_id,status,stop_order").eq("route_id",routeId).limit(13),
   db.from("route_stop_items").select("id,route_stop_id,machine_id,product_id,planned_quantity,picked_quantity,filled_quantity,returned_quantity,is_checked,slot_allocations,source,created_at,updated_at").eq("route_id",routeId).limit(501),
   db.from("route_pickup_batches").select("id").eq("route_id",routeId).is("returned_to_assigned_at",null).or("prepared_at.not.is.null,confirmed_at.not.is.null,storage_deducted.eq.true").limit(1),
   client.from("routes").select("id,operator_id,status").eq("id",routeId).maybeSingle(),
   db.from("route_pick_list_items").select("id").eq("route_id",routeId).eq("is_active",true).or("is_checked.eq.true,picked_qty.gt.0").limit(1),
   db.from("inventory_movements").select("id").eq("related_route_id",routeId).eq("reason","storage_to_operator_bag").limit(1)
  ]);
  if([latest,latestItems,recentBatch,latestRoute,recentChecklist,recentMovement].some(r=>r.error))return skipped("pickup_safety_changed");
  if(!latestRoute.data||latestRoute.data.operator_id!==route.operator_id||latestRoute.data.status!==route.status||recentBatch.data?.length||recentChecklist.data?.length||recentMovement.data?.length)return skipped("pickup_started_during_refresh");
  const signature=(rows:readonly {id:unknown}[])=>JSON.stringify([...rows].sort((a,b)=>String(a.id).localeCompare(String(b.id))));
  if(signature(stops)!==signature(latest.data??[])||signature(items)!==signature(latestItems.data??[]))return skipped("plan_changed_during_refresh");
  const recommendations=buildMorningPickupRecommendations(lines,machineMap,warehouse);
  return json({ok:true,eligible:true,recommendations,checkedAt:new Date().toISOString()});
 }catch{
  console.warn("[operator:morning-pickup] Refresh unavailable; nightly plan retained",{routeId});
  return json({ok:false,error:"Fresh quantity check unavailable. Original plan retained."},503);
 }
}
