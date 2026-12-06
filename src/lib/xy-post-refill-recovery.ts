import "server-only";
import {getSupabaseAdminClient} from "@/lib/supabase-server";
import {queuedProductReadbackMatches,isSafeStockPreservingQueuedRelabel,stockPreservingRecoveryQuantity} from "@/lib/xy-product-change-quantity";

/**
 * Recheck recent explicit operator instructions even after XY said they were
 * verified. Imported stock is only a signal to re-open the durable queue;
 * the normal protected worker reads XY directly before any repair.
 * Never replay an old stock count or guess a replacement for a third SKU.
 */
export async function recoverRecentXyConfiguration(now = new Date()) {
  const db=getSupabaseAdminClient();
  if(!db)throw Error("Protected XY recovery database unavailable.");
  const cutoff=new Date(now.getTime()-24*3600_000).toISOString();
  const [products,prices]=await Promise.all([
    db.from("xy_pending_slot_changes").select("id,route_stop_id,machine_id,slot_code,previous_vms_product_id,previous_stock_qty,target_vms_product_id,target_stock_qty,target_price_lyd,smart_route_swap,physical_change_confirmed,lane_disabled_confirmed,zero_stock_relabel,status,created_at,verified_at,last_error").gte("created_at",cutoff).order("created_at",{ascending:false}).limit(500),
    db.from("xy_stop_quantity_syncs").select("id,route_stop_id,machine_id,slot_code,expected_vms_product_id,expected_price_lyd,target_price_lyd,update_stock,status,created_at,updated_at,verified_at").gte("created_at",cutoff).order("updated_at",{ascending:false}).limit(500),
  ]);
  if(products.error||prices.error)throw Error("Recent XY intentions unavailable.");
  const productRows=products.data??[],priceRows=prices.data??[];
  if(productRows.length>=500||priceRows.length>=500)throw Error("XY recovery scope incomplete.");
  const report={checked:0,reopened:0,skipped:0,errors:0};
  const key=(r:{machine_id:string;slot_code:string})=>r.machine_id+":"+Number(r.slot_code);
  const seen=new Set<string>();
  // Compare the newest intent for each lane, not an older successful request.
  const intents=[
    ...productRows.map(row=>({kind:"product" as const,row,at:row.created_at})),
    ...priceRows.filter(row=>row.target_price_lyd!==null).map(row=>({kind:"price" as const,row,at:row.updated_at})),
  ].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  for(const intent of intents){
    const row=intent.row,k=key(row);
    if(seen.has(k))continue;
    seen.add(k);
    if(row.status!=="verified"&&row.status!=="conflict")continue;
    if(intent.kind==="product"&&!isSafeStockPreservingQueuedRelabel(intent.row))continue;
    if(intent.kind==="price"&&(intent.row.update_stock||row.status!=="verified"))continue;
    if(row.status==="conflict"&&(intent.kind!=="product"||!/^XY reports the target product but stock\/price differs/.test(intent.row.last_error??"")))continue;
    report.checked++;
    try{
      const [stop,newer,hidden,stock]=await Promise.all([
        db.from("route_stops").select("status,route_id,machine_id,completed_at").eq("id",row.route_stop_id).maybeSingle(),
        db.from("route_stops").select("id").eq("machine_id",row.machine_id).neq("id",row.route_stop_id).or(`arrived_at.gt.${row.created_at},completed_at.gt.${row.created_at}`).limit(1),
        db.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",row.machine_id),
        db.from("latest_vms_stock_by_slot").select("id,slot_code,vms_product_id,current_qty,capacity,captured_at").eq("machine_id",row.machine_id).eq("slot_code",row.slot_code).maybeSingle(),
      ]);
      if(stop.error||newer.error||hidden.error||stock.error)throw Error("Cannot establish current lane ownership.");
      if(!stop.data||stop.data.machine_id!==row.machine_id||stop.data.status!=="completed"||(newer.data??[]).length||(hidden.data??[]).some(h=>Number(h.slot_code)===Number(row.slot_code))||!stock.data){report.skipped++;continue;}
      const observed=stock.data;
      const observedAt=Date.parse(observed.captured_at);
      const referenceAt=Math.max(Date.parse(row.created_at),Date.parse(row.verified_at??row.created_at),Date.parse(stop.data.completed_at??row.created_at));
      if(!Number.isFinite(observedAt)||!Number.isFinite(referenceAt)||observedAt<=referenceAt||now.getTime()-observedAt>30*60_000||observedAt>now.getTime()+60_000){report.skipped++;continue;}
      const snapshot=await db.from("vms_stock_snapshots").select("vms_selling_price_lyd,import_row_status,source_provider").eq("id",observed.id).maybeSingle();
      if(snapshot.error)throw Error("Current XY price unavailable.");
      if(!snapshot.data||snapshot.data.import_row_status!=="imported"||snapshot.data.source_provider!=="xy"){report.skipped++;continue;}
      const lane={vmsProductId:observed.vms_product_id,priceLyd:snapshot.data.vms_selling_price_lyd===null?null:Number(snapshot.data.vms_selling_price_lyd),currentQty:observed.current_qty,capacity:observed.capacity};
      // Direct photo/swap writes or newer operator edits also supersede the intent.
      const audit=await db.from("system_activity_logs").select("id,metadata,action").eq("entity_id",row.machine_id).gt("created_at",row.created_at).in("action",["xy_slot_product_change","xy_slot_product_change_unverified","xy_slot_product_change_rejected","xy_slot_swap"]).limit(500);
      if(audit.error||(audit.data??[]).length>=500)throw Error("Later XY activity cannot be verified.");
      const superseded=(audit.data??[]).some(a=>{
        const m=a.metadata??{};
        if(m.queued===true)return false;
        // Activity from the originating request is allowed only if it records
        // the same requested product/price. Swaps are treated conservatively.
        if(a.action==="xy_slot_swap")return true;
        if(Number(m.slot_code)!==Number(row.slot_code))return false;
        return intent.kind==="price"||String(m.selected_vms_product_id??"")!==intent.row.target_vms_product_id;
      });
      if(superseded){report.skipped++;continue;}
      if(intent.kind==="product"){
        const desired=intent.row;
        const matches=queuedProductReadbackMatches(desired,lane,true);
        if((row.status==="verified"&&matches)||(row.status==="conflict"&&!matches)||stockPreservingRecoveryQuantity(desired,lane)===null)continue;
        const updated=await db.from("xy_pending_slot_changes").update({status:"pending",next_attempt_at:now.toISOString(),updated_at:now.toISOString(),last_error:matches?"Fresh snapshot matches earlier conflict; direct XY verification queued.":"Post-refill XY drift detected; automatic product/price repair queued."}).eq("id",row.id).eq("status",row.status).select("id").maybeSingle();
        if(updated.error){if(updated.error.code==="23505")continue;throw updated.error;}
        if(updated.data)report.reopened++;
      }else{
        const desired=intent.row;
        const target=Number(desired.target_price_lyd),prior=Number(desired.expected_price_lyd);
        // Recover known price reversion, not a third, possibly intentional price.
        if(lane.vmsProductId!==desired.expected_vms_product_id||lane.priceLyd===null||!Number.isFinite(target)||target<=0||Math.abs(lane.priceLyd-target)<0.001||!Number.isFinite(prior)||prior<=0||Math.abs(lane.priceLyd-prior)>=0.001)continue;
        const updated=await db.from("xy_stop_quantity_syncs").update({status:"pending",next_attempt_at:now.toISOString(),last_error:"Post-refill XY price reverted; automatic correction queued."}).eq("id",row.id).eq("status","verified").eq("updated_at",desired.updated_at).select("id").maybeSingle();
        if(updated.error)throw updated.error;
        if(updated.data)report.reopened++;
      }
    }catch(error){report.errors++;console.warn("[xy-post-refill] Could not check lane",row.id,error);}
  }
  return report;
}
