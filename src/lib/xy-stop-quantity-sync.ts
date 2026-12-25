import "server-only";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { readXyMachineLayout, setXySlotProduct, verifyXySlot } from "@/lib/xy-vms-control";
import {isRetryableXyProductResponse,queuedProductReadbackMatches} from "@/lib/xy-product-change-quantity";

type SyncRow = {
  id: string;
  route_id: string;
  route_stop_id: string;
  machine_id: string;
  vms_machine_id: string;
  slot_code: string;
  expected_vms_product_id: string;
  expected_xy_qty: number;
  target_qty: number;
  max_capacity: number;
  expected_price_lyd: number | null;
  target_price_lyd: number | null;
  update_stock: boolean;
  apply_immediately: boolean;
  product_request_id: string|null;
  dispatch_started_at:string|null;
  attempt_count: number;
  created_at: string;
};

export async function retryPendingStopXyQuantities(onlyIds?: string[]) {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error("Protected XY sync queue is not configured.");
  const query = db.from("xy_stop_quantity_syncs")
    .select("id,route_id,route_stop_id,machine_id,vms_machine_id,slot_code,expected_vms_product_id,expected_xy_qty,target_qty,max_capacity,expected_price_lyd,target_price_lyd,update_stock,apply_immediately,product_request_id,dispatch_started_at,attempt_count,created_at")
    .eq("status", "pending").lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at", { ascending: true }).order("created_at", { ascending: true }).limit(5);
  const {data,error}=await (onlyIds ? query.in("id",onlyIds) : query);
  if (error) throw error;
  const summary = { checked: 0, verified: 0, waiting: 0, offline: 0, conflict: 0, errors: 0 };

  for (const row of (data ?? []) as SyncRow[]) {
    summary.checked++;
    const time = new Date();
    const { data: claimed, error: claimError } = await db.from("xy_stop_quantity_syncs")
      .update({
        attempt_count: row.attempt_count + 1,
        last_attempt_at: time.toISOString(),
        next_attempt_at: new Date(time.getTime() + 2 * 60_000).toISOString(),
      })
      .eq("id", row.id).eq("status", "pending").eq("attempt_count", row.attempt_count)
      .select("id").maybeSingle();
    if (claimError || !claimed) { summary.waiting++; continue; }

    const settle = async (status: "pending" | "verified" | "conflict", details: string | null, offline = false) => {
      const { error: updateError } = await db.from("xy_stop_quantity_syncs").update({
        // Back off explicit offline rejections only. Uncertain delivery still gets prompt readback.
        ...(offline && row.attempt_count >= 2 ? {
          next_attempt_at: new Date(Date.now() + Math.min(15, 2 ** Math.min(row.attempt_count, 4)) * 60_000).toISOString(),
        } : {}),
        status, last_error: details?.slice(0, 750) ?? null,
        updated_at: new Date().toISOString(),
        ...(status === "verified" ? { verified_at: new Date().toISOString() } : {}),
      }).eq("id", row.id).eq("status", "pending").eq("attempt_count",row.attempt_count+1);
      if (updateError) console.error("[xy-stop-quantities] Failed updating queue status", updateError);
    };

    try {
      const { data: stop, error: stopError } = await db.from("route_stops")
        .select("id,status,route_id,machine_id").eq("id", row.route_stop_id).maybeSingle();
      if (stopError || !stop || stop.route_id !== row.route_id || stop.machine_id !== row.machine_id) {
        await settle("conflict", "Route stop identity changed. Admin review required.");
        summary.conflict++; continue;
      }
      if (["skipped", "canceled", "cancelled"].includes(String(stop.status))) {
        await settle("conflict", "Stop cancelled/skipped before machine stock confirmation.");
        summary.conflict++; continue;
      }
      if (!row.apply_immediately && stop.status !== "completed") { summary.waiting++; continue; }
      // Keep retrying through lengthy power/network outages. A pending request
      // can only be applied when XY still reports the exact original product
      // AND original stock baseline; any interim sale/change stops the write.
      const { data: relabel, error: relabelError } = await db.from("xy_pending_slot_changes")
        .select("id").eq("machine_id", row.machine_id).eq("slot_code", row.slot_code)
        .eq("status", "pending").limit(1);
      if (relabelError || (relabel ?? []).length) {
        // Product mapping changes take precedence. Never write stock for an uncertain SKU.
        summary.waiting++;
        continue;
      }

      if(row.product_request_id){
        const parent=await db.from("xy_pending_slot_changes").select("status,target_vms_product_id,route_stop_id,slot_code")
          .eq("id",row.product_request_id).maybeSingle();
        if(parent.error) throw parent.error;
        if(parent.data?.status==="pending"){summary.waiting++;continue;}
        if(parent.data?.status!=="verified" || parent.data.target_vms_product_id!==row.expected_vms_product_id ||
           parent.data.route_stop_id!==row.route_stop_id || parent.data.slot_code!==row.slot_code){
          await settle("conflict","Replacement not verified. Stock held for management review.");
          summary.conflict++;continue;
        }
      }
      const slots = await readXyMachineLayout(row.vms_machine_id);
      const matchingSlots = slots.filter((slot) => Number(slot.slotCode) === Number(row.slot_code));
      const current = matchingSlots[0];
      if (matchingSlots.length !== 1 || !current || current.slotCode!==row.slot_code || !current.vmsProductId || /^(?:0+|null|undefined)$/i.test(current.vmsProductId)
          || current.currentQty === null || !Number.isSafeInteger(current.currentQty) || current.currentQty < 0
          || current.capacity === null || !Number.isSafeInteger(current.capacity) || current.capacity <= 0
          || current.currentQty > current.capacity
          || current.priceLyd === null || !Number.isFinite(current.priceLyd) || current.priceLyd <= 0) {
        await settle("pending", "XY lane data temporarily incomplete; will check again.");
        summary.waiting++; continue;
      }
      if (current.vmsProductId !== row.expected_vms_product_id
          || (row.update_stock && current.capacity !== null && row.target_qty > current.capacity)
          || (row.update_stock && row.target_qty > row.max_capacity)) {
        await settle("conflict", "XY product or lane capacity has changed; old quantity request was not sent.");
        summary.conflict++; continue;
      }
      const desiredPrice = row.target_price_lyd === null
        ? current.priceLyd : Number(row.target_price_lyd);
      const priceAlreadySet = Math.abs(current.priceLyd - desiredPrice) < 0.001;
      const qtyAlreadySet = !row.update_stock || current.currentQty === row.target_qty;

      if (priceAlreadySet && qtyAlreadySet) {
        await settle("verified", null);
        summary.verified++; continue;
      }
      if (row.target_price_lyd !== null
          && row.expected_price_lyd !== null
          && !priceAlreadySet
          && Math.abs(current.priceLyd - Number(row.expected_price_lyd)) > 0.001) {
        await settle("conflict", "XY selling price changed since this edit; manual review required.");
        summary.conflict++; continue;
      }
      if (row.update_stock && !qtyAlreadySet && current.currentQty !== row.expected_xy_qty) {
        await settle("conflict", "XY stock changed since the operator saved the quantity. Recheck; no stale overwrite.");
        summary.conflict++; continue;
      }
      // A delayed or reopened price command must not overwrite a newer
      // visit, hidden lane, product change or machine reassignment.
      const [newerVisit,hidden,machine,newerProduct]=await Promise.all([
        db.from("route_stops").select("id").eq("machine_id",row.machine_id).neq("id",row.route_stop_id).or(`arrived_at.gt.${row.created_at},completed_at.gt.${row.created_at}`).limit(1),
        db.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",row.machine_id),
        db.from("machines").select("vms_machine_id").eq("id",row.machine_id).maybeSingle(),
        db.from("xy_pending_slot_changes").select("id").eq("machine_id",row.machine_id).eq("slot_code",row.slot_code).gt("created_at",row.created_at).neq("status","cancelled").limit(1),
      ]);
      if(newerVisit.error||hidden.error||machine.error||newerProduct.error)throw Error("Cannot check newer machine changes before XY write.");
      if((newerVisit.data??[]).length||(hidden.data??[]).some(h=>Number(h.slot_code)===Number(row.slot_code))||!machine.data||String(machine.data.vms_machine_id)!==row.vms_machine_id||(newerProduct.data??[]).length){
        await settle("conflict","Newer visit, product intent or machine configuration superseded the old selection request.");
        summary.conflict++;continue;
      }
      const freshSlots=(await readXyMachineLayout(row.vms_machine_id)).filter(slot=>Number(slot.slotCode)===Number(row.slot_code));
      const fresh=freshSlots.length===1?freshSlots[0]:null;
      if(!fresh||fresh.slotCode!==row.slot_code||fresh.vmsProductId!==current.vmsProductId||fresh.priceLyd!==current.priceLyd||fresh.currentQty!==current.currentQty||fresh.capacity!==current.capacity){
        await settle("pending","XY changed during safety checks; retrying with fresh data.");summary.waiting++;continue;
      }
      const desiredQty = row.update_stock ? row.target_qty : current.currentQty;

      // After uncertain delivery even a return to the baseline could be a sale.
      // Verify only. Never resend an absolute count after timeout or crash.
      if(row.update_stock){
        if(row.dispatch_started_at){
          const expired=Date.now()-Date.parse(row.dispatch_started_at)>30*60_000;
          await settle(expired?"conflict":"pending","Count sent; waiting for readback. No repeat stock write.");
          summary.waiting++;continue;
        }
        const dispatch=await db.from("xy_stop_quantity_syncs").update({dispatch_started_at:new Date().toISOString()})
          .eq("id",row.id).eq("status","pending").eq("attempt_count",row.attempt_count+1).is("dispatch_started_at",null).select("id").maybeSingle();
        if(dispatch.error||!dispatch.data){summary.waiting++;continue;}
      }
      const result = await setXySlotProduct({
        vmsMachineId: row.vms_machine_id,
        slotCode: row.slot_code,
        vmsProductId: row.expected_vms_product_id,
        priceLyd: desiredPrice,
        stockQty: desiredQty,
      });
      if (!result.accepted) {
        if (isRetryableXyProductResponse(result)) {
          const offline=/设备不在线|offline|not online/i.test(result.message??"");
          if(offline && row.update_stock) await db.from("xy_stop_quantity_syncs").update({dispatch_started_at:null})
            .eq("id",row.id).eq("status","pending").eq("attempt_count",row.attempt_count+1);
          await settle("pending", offline?"Machine is offline; will retry.":"XY delivery uncertain. Readback scheduled.", offline);
          summary.offline++;
        } else {
          await settle("conflict", `XY rejected stock update: ${result.message ?? result.code ?? "unknown"}`);
          summary.conflict++;
        }
        continue;
      }

      const verified = await verifyXySlot({
        vmsMachineId: row.vms_machine_id,
        slotCode: row.slot_code,
        expectedVmsProductId: row.expected_vms_product_id,
        expectedPriceLyd: desiredPrice,
        expectedStockQty: desiredQty,
      });
      if (!verified.verified && !(row.update_stock===false && verified.state && queuedProductReadbackMatches({target_vms_product_id:row.expected_vms_product_id,target_price_lyd:desiredPrice,target_stock_qty:desiredQty},verified.state,true))) {
        await settle("pending", "XY accepted the selection update; readback pending.");
        summary.waiting++; continue;
      }
      await settle("verified", null);
      summary.verified++;
    } catch (cause) {
      console.warn("[xy-stop-quantities] Retrying stock sync failed", {
        id: row.id, routeId: row.route_id, slotCode: row.slot_code,
        error: cause instanceof Error ? cause.message : String(cause),
      });
      await settle("pending", cause instanceof Error ? cause.message : "Unable to reach XY");
      summary.errors++;
    }
  }
  return summary;
}
