import { revalidatePath } from "next/cache";
import { getCurrentProfile } from "@/lib/auth";
import { isOwnerAdminRole } from "@/lib/authz";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { retryPendingXySlotChanges } from "@/lib/xy-pending-slot-changes";
import { retryPendingStopXyQuantities } from "@/lib/xy-stop-quantity-sync";
import { readXyMachineLayout } from "@/lib/xy-vms-control";
import { isSafeStockPreservingQueuedRelabel } from "@/lib/xy-product-change-quantity";

async function checkWrite(form:FormData){
  "use server";
  const profile=await getCurrentProfile();
  const db=getSupabaseAdminClient();
  if(!profile||!isOwnerAdminRole(profile)||!db)throw Error("Admin access required");
  const product=form.get("kind")==="product";
  const table=product?"xy_pending_slot_changes":"xy_stop_quantity_syncs";
  const {data:row,error}=await db.from(table).select("*").eq("id",String(form.get("id"))).single();
  if(error||!row)throw Error("Request unavailable");
  if(row.status==="pending"){
    // Use the normal lease, backoff and safety checks even for an admin retry.
    if(product)await retryPendingXySlotChanges(row.id);
    else await retryPendingStopXyQuantities([row.id]);
  }else if(row.status==="conflict"){
    // Review only. A correction must be made from a new physical observation.
    const machine=await db.from("machines").select("vms_machine_id").eq("id",row.machine_id).single();
    if(machine.data?.vms_machine_id!==row.vms_machine_id)throw Error("Machine assignment changed");
    const lanes=(await readXyMachineLayout(row.vms_machine_id)).filter(l=>Number(l.slotCode)===Number(row.slot_code));
    const lane=lanes[0];
    if(lanes.length!==1||lane.slotCode!==row.slot_code)throw Error("Ambiguous lane");
    const match=lane.vmsProductId===(product?row.target_vms_product_id:row.expected_vms_product_id)
      && lane.priceLyd!==null && lane.priceLyd>0 && (row.target_price_lyd===null||lane.priceLyd===Number(row.target_price_lyd))
      && lane.capacity!==null && lane.currentQty!==null && Number.isInteger(lane.currentQty) && lane.currentQty>=0 && lane.currentQty<=lane.capacity
      && (product?isSafeStockPreservingQueuedRelabel(row)||lane.currentQty===row.target_stock_qty:!row.update_stock||lane.currentQty===row.target_qty);
    // Never clear a historic conflict based solely on today's matching stock.
    const audit=await db.from("system_activity_logs").insert({action:"xy_conflict_readback",entity_type:"machine_xy_layout",
      entity_id:row.machine_id,entity_label:row.vms_machine_id,summary:"Admin checked disputed selection "+row.slot_code,
      metadata:{request_id:row.id,checked_by:profile.id,match,sku:lane.vmsProductId,price:lane.priceLyd,qty:lane.currentQty}});
    if(audit.error)throw Error("Could not save review");
  }
  revalidatePath("/admin/vms-api");
}

export async function VisitWrites(){
  const db=getSupabaseAdminClient();
  if(!db)return null;
  const [labels,counts,staff,stock,machines,reviews]=await Promise.all([
    db.from("xy_pending_slot_changes").select("*").in("status",["pending","conflict"]).order("created_at",{ascending:false}),
    db.from("xy_stop_quantity_syncs").select("*").in("status",["pending","conflict"]).order("created_at",{ascending:false}),
    db.from("team_members").select("id,auth_user_id,full_name"),
    db.from("latest_vms_stock_by_slot").select("id,machine_id,slot_code,vms_product_id,vms_product_name,current_qty,captured_at").eq("source_provider","xy"),
    db.from("machines").select("id,name"),
    db.from("system_activity_logs").select("metadata,created_at").eq("action","xy_conflict_readback").order("created_at",{ascending:false}).limit(100),
  ]);
  if(labels.error||counts.error||stock.error)return <p role="alert">Unable to check all XY requests. Refresh this page.</p>;
  const rows=[...labels.data.map(row=>({...row,kind:"product"})),...counts.data.map(row=>({...row,kind:"selection"}))];
  const ids=stock.data.filter(s=>rows.some(r=>r.machine_id===s.machine_id&&r.slot_code===s.slot_code)).map(s=>s.id);
  const prices=ids.length?await db.from("vms_stock_snapshots").select("id,vms_selling_price_lyd").in("id",ids):null;
  const date=(v:string)=>new Date(v).toLocaleString("en-GB",{timeZone:"Africa/Tripoli"});
  return <div className="mt-4 space-y-3">
    <h3 className="font-semibold">Open requests · طلبات المزامنة ({rows.length})</h3>
    {rows.map(row=>{
      const s=stock.data.find(l=>l.machine_id===row.machine_id&&l.slot_code===row.slot_code);
      const who=staff.data?.find(t=>t.id===row.created_by_user_id||t.auth_user_id===row.created_by_user_id);
      const review=reviews.data?.find(r=>r.metadata?.request_id===row.id);
      const product=row.kind==="product";
      return <article key={row.id} className="rounded-xl border p-3 text-sm">
        <strong>{machines.data?.find(m=>m.id===row.machine_id)?.name} · {row.slot_code} · {row.status}</strong>
        <p>{who?.full_name??row.created_by_user_id} · {date(row.created_at)} · {row.attempt_count} worker attempts</p>
        <p>XY {s?date(s.captured_at):"—"} · {s?.vms_product_name} ({s?.vms_product_id}) · {s?.current_qty??"—"} units · {prices?.data?.find(p=>p.id===s?.id)?.vms_selling_price_lyd??"—"} LYD</p>
        <p>Requested · SKU {row.target_vms_product_id??row.expected_vms_product_id} · {product?(row.physical_change_confirmed||row.zero_stock_relabel?row.target_stock_qty:"Keep live count"):row.update_stock?row.target_qty:"Keep live count"} · {row.target_price_lyd??"Keep price"} {row.target_price_lyd?"LYD":""}</p>
        <p className="text-amber-900">{row.last_error}</p>
        {review?<p>Checked {date(review.created_at)} · {review.metadata.sku} · {review.metadata.qty} units · {review.metadata.price} LYD</p>:null}
        <form action={checkWrite} className="mt-2 flex flex-wrap items-center gap-3">
          <input type="hidden" name="id" value={row.id}/><input type="hidden" name="kind" value={row.kind}/>
          <button className="btn-secondary">{row.status==="pending"?"Retry if due":"Check XY without writing"}</button>
          <a className="underline" href={`/routes/${row.route_id}`}>Review visit</a>
        </form>
        {row.status==="conflict"?<p>Check the physical lane and record any correction on a new visit. Historical commands cannot be replayed.</p>:null}
      </article>;
    })}
  </div>;
}
