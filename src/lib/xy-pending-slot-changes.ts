import "server-only";
import {retryPendingStopXyQuantities} from "@/lib/xy-stop-quantity-sync";

import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { readXyMachineLayout, setXySlotProduct, verifyXySlot } from "@/lib/xy-vms-control";
import { isSafeStockPreservingQueuedRelabel, queuedProductReadbackMatches, isRetryableXyProductResponse, stockPreservingRecoveryQuantity } from "@/lib/xy-product-change-quantity";

type PendingChange = {
  id: string;
  route_id: string;
  route_stop_id: string;
  machine_id: string;
  vms_machine_id: string;
  slot_code: string;
  previous_vms_product_id: string;
  previous_stock_qty: number;
  observed_price: number|null;
  observed_capacity: number|null;
  target_product_id: string;
  target_vms_product_id: string;
  target_price_lyd: number;
  target_stock_qty: number;
  smart_route_swap: boolean;
  physical_change_confirmed: boolean;
  lane_disabled_confirmed: boolean;
  zero_stock_relabel: boolean;
  status: string;
  created_at: string;
  attempt_count: number;
};

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error ?? "Unknown XY error");
}

export async function retryPendingXySlotChanges(onlyId?: string) {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error("Protected XY queue database is unavailable.");

  const query = db.from("xy_pending_slot_changes")
    .select("id,route_id,route_stop_id,machine_id,vms_machine_id,slot_code,previous_vms_product_id,previous_stock_qty,observed_price,observed_capacity,target_product_id,target_vms_product_id,target_price_lyd,target_stock_qty,smart_route_swap,physical_change_confirmed,lane_disabled_confirmed,zero_stock_relabel,status,created_at,attempt_count")
    .eq("status", "pending")
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at", { ascending: true }).order("created_at", { ascending: true })
    .limit(4);
  const {data:due,error}=await (onlyId ? query.eq("id",onlyId) : query);
  if (error) throw error;

  const report = { checked: 0, verified: 0, offline: 0, conflicts: 0, waiting: 0, errors: 0 };
  for (const item of (due ?? []) as PendingChange[]) {
    report.checked++;
    const now = new Date();
    const { data: claimed, error: claimError } = await db.from("xy_pending_slot_changes")
      .update({
        attempt_count: item.attempt_count + 1,
        last_attempt_at: now.toISOString(),
        next_attempt_at: new Date(now.getTime() + 2 * 60_000).toISOString(),
      })
      .eq("id", item.id).eq("status", "pending").eq("attempt_count", item.attempt_count)
      .select("id").maybeSingle();
    if (claimError || !claimed) { report.waiting++; continue; }

    const setState = async (status: "verified" | "conflict" | "pending", lastError: string | null) => {
      const {data: settled,error: settleError} = await db.from("xy_pending_slot_changes").update({
        status,
        last_error: lastError?.slice(0, 1000) ?? null,
        updated_at: new Date().toISOString(),
        ...(status === "verified" ? { verified_at: new Date().toISOString() } : {}),
      }).eq("id", item.id).eq("status", "pending").eq("attempt_count",item.attempt_count+1).select("id").maybeSingle();
      if(settleError||!settled) throw new Error("Queued XY change could not be settled; readback will be checked again.");
      if(status==="verified"){
        const child=await db.from("xy_stop_quantity_syncs").select("id").eq("product_request_id",item.id).eq("status","pending").maybeSingle();
        if(child.data)await retryPendingStopXyQuantities([child.data.id]).catch(()=>{ /* cron resumes */ });
      }
    };

    try {
      const { data: stop, error: stopError } = await db.from("route_stops")
        .select("status, route_id, machine_id").eq("id", item.route_stop_id).maybeSingle();
      if (stopError || !stop) throw stopError ?? new Error("Route stop missing.");
      const safeZeroStockRelabel = item.zero_stock_relabel === true
        && item.target_stock_qty === 0
        && item.smart_route_swap === false
        && item.physical_change_confirmed === false
        && item.lane_disabled_confirmed === false;
      const safePreserveStockRelabel = isSafeStockPreservingQueuedRelabel(item);
      const safeNonPhysicalRelabel = safeZeroStockRelabel || safePreserveStockRelabel;
      if (stop.route_id !== item.route_id || stop.machine_id !== item.machine_id
        || (!safeNonPhysicalRelabel && (!item.physical_change_confirmed || !item.lane_disabled_confirmed))) {
        await setState("conflict", "Queue ownership or physical safety confirmation changed.");
        report.conflicts++;
        continue;
      }
      if (["skipped", "canceled", "cancelled"].includes(String(stop.status))) {
        await setState("conflict", "Stop was cancelled or skipped. Admin review required.");
        report.conflicts++;
        continue;
      }
      if (!safeNonPhysicalRelabel && stop.status !== "completed") {
        if (["skipped", "canceled", "cancelled"].includes(String(stop.status))) {
          await setState("conflict", "Stop was not completed. Manual review required.");
          report.conflicts++;
        } else {
          report.waiting++;
        }
        continue;
      }
      if (now.getTime() - Date.parse(item.created_at) > 48 * 3_600_000) {
        await setState("conflict", "Queued XY change is older than 48 hours; manual verification required.");
        report.conflicts++;
        continue;
      }

      const layout = await readXyMachineLayout(item.vms_machine_id);
      const matches = layout.filter(row=>Number(row.slotCode)===Number(item.slot_code));
      const before = matches.length===1 && matches[0].slotCode===item.slot_code ? matches[0] : null;
      if (!before || before.currentQty === null || !Number.isSafeInteger(before.currentQty) || before.currentQty<0 || before.capacity===null || !Number.isSafeInteger(before.capacity) || before.capacity<=0 || before.currentQty>before.capacity || !before.vmsProductId || /^(?:0+|null|undefined)$/i.test(before.vmsProductId) || before.priceLyd===null || !Number.isFinite(before.priceLyd) || before.priceLyd<=0) {
        await setState("pending", "XY lane data temporarily incomplete or ambiguous; checking again without sending a write.");
        report.waiting++;
        continue;
      }
      if (before.vmsProductId === item.target_vms_product_id) {
        if (queuedProductReadbackMatches(item,before,safePreserveStockRelabel)) {
          await setState("verified", null);
          report.verified++;
          continue;
        }
        // Relabels can repair a wrong price using the current quantity.
        // Explicit stock instructions must never replay an old count.
        if (!safePreserveStockRelabel) {
          await setState("pending", "XY reports target product; remaining price/explicit stock verification pending. No stale stock overwrite.");
          report.waiting++;
          continue;
        }
      }
      if (item.observed_capacity!=null && before.capacity!==item.observed_capacity ||
          item.observed_price!=null && before.priceLyd!==Number(item.observed_price) && before.priceLyd!==Number(item.target_price_lyd)) {
        await setState("conflict","New lane capacity or price observed. Review before correction.");
        report.conflicts++;continue;
      }
      const recoveryQty = safePreserveStockRelabel ? stockPreservingRecoveryQuantity(item,before) : null;
      if (safePreserveStockRelabel ? recoveryQty===null : (before.vmsProductId !== item.previous_vms_product_id
        || (safeZeroStockRelabel
            ? before.currentQty > item.previous_stock_qty
            : before.currentQty !== item.previous_stock_qty))) {
        // Unknown product identity or a changed explicit stock baseline: do not write.
        await setState("conflict", "XY product or quantity changed since queueing; manual review required.");
        report.conflicts++;
        continue;
      }

      // Revalidate authorization against current catalog and machine configuration
      // before any retry. A historical edit must never overwrite a later visit.
      const [{data: mappings,error: mappingError},{data: hidden,error: hiddenError},{data: machine,error: machineError},{data: newerStops,error: newerError},{data: latestStop,error: latestStopError},{data: newerProduct,error: newerProductError},{data: newerPrice,error: newerPriceError}] = await Promise.all([
        db.from("vms_product_mappings").select("product_id,vms_product_id").eq("match_status","confirmed").or(`product_id.eq.${item.target_product_id},vms_product_id.eq.${item.target_vms_product_id}`).limit(100),
        db.from("xy_hidden_machine_selections").select("slot_code").eq("machine_id",item.machine_id),
        db.from("machines").select("vms_machine_id").eq("id",item.machine_id).maybeSingle(),
        db.from("route_stops").select("id").eq("machine_id",item.machine_id).neq("id",item.route_stop_id).or(`arrived_at.gt.${item.created_at},completed_at.gt.${item.created_at}`).limit(1),
        db.from("route_stops").select("status,route_id,machine_id").eq("id",item.route_stop_id).maybeSingle(),
        db.from("xy_pending_slot_changes").select("id").eq("machine_id",item.machine_id).eq("slot_code",item.slot_code).gt("created_at",item.created_at).neq("status","cancelled").limit(1),
        db.from("xy_stop_quantity_syncs").select("id").eq("machine_id",item.machine_id).eq("slot_code",item.slot_code).is("product_request_id",null).gt("updated_at",item.created_at).not("target_price_lyd","is",null).neq("status","cancelled").limit(1),
      ]);
      if(mappingError||hiddenError||machineError||newerError||latestStopError||newerProductError||newerPriceError) throw new Error("Cannot revalidate current mapping/visit before retry.");
      if(!machine||String(machine.vms_machine_id)!==item.vms_machine_id||!latestStop||latestStop.route_id!==item.route_id||latestStop.machine_id!==item.machine_id||["skipped","canceled","cancelled"].includes(String(latestStop.status))||(newerStops??[]).length||(newerProduct??[]).length||(newerPrice??[]).length||(hidden??[]).some(row=>Number(row.slot_code)===Number(item.slot_code))||!(mappings??[]).length||(mappings??[]).length>=100||(mappings??[]).some(row=>row.product_id!==item.target_product_id||String(row.vms_product_id)!==item.target_vms_product_id)||(!safePreserveStockRelabel&&item.target_stock_qty>before.capacity)) {
        await setState("conflict","Machine, mapping, lane capacity or newer refill changed; old command not resent.");
        report.conflicts++;
        continue;
      }
      // Refresh immediately before sending the combined XY command. A fresh
      // count replaces the historical count only for a stock-preserving edit.
      // A second read guards changes during DB checks, not an atomic XY CAS.
      const freshRows = (await readXyMachineLayout(item.vms_machine_id)).filter(row=>Number(row.slotCode)===Number(item.slot_code));
      const fresh = freshRows.length===1 && freshRows[0].slotCode===item.slot_code ? freshRows[0] : null;
      if(!fresh || fresh.vmsProductId!==before.vmsProductId || fresh.priceLyd!==before.priceLyd || fresh.capacity!==before.capacity || fresh.currentQty!==before.currentQty){
        await setState("pending","XY changed during safety checks; retrying with a fresh read.");
        report.waiting++;
        continue;
      }
      const desiredQty = safePreserveStockRelabel ? stockPreservingRecoveryQuantity(item,fresh) : item.target_stock_qty;
      if(desiredQty===null){await setState("pending","Fresh lane stock unavailable.");report.waiting++;continue;}
      const write = await setXySlotProduct({
        vmsMachineId: item.vms_machine_id,
        slotCode: item.slot_code,
        vmsProductId: item.target_vms_product_id,
        priceLyd: Number(item.target_price_lyd),
        stockQty: desiredQty,
      });
      if (!write.accepted) {
        if (isRetryableXyProductResponse(write)) {
          await setState("pending", /设备不在线|offline|not online/i.test(write.message??"") ? "Machine offline; retry scheduled." : "XY temporarily unavailable or response uncertain. Automatic readback/retry scheduled.");
          report.offline++;
        } else {
          await setState("conflict", `XY rejected queued change: ${write.message ?? write.code ?? "unknown"}`);
          report.conflicts++;
        }
        continue;
      }
      const verified = await verifyXySlot({
        vmsMachineId: item.vms_machine_id,
        slotCode: item.slot_code,
        expectedVmsProductId: item.target_vms_product_id,
        expectedPriceLyd: Number(item.target_price_lyd),
        expectedStockQty: desiredQty,
      });
      if (!verified.verified && !(verified.state && queuedProductReadbackMatches(item,verified.state,safePreserveStockRelabel))) {
        // Vendor accepted; retry is idempotent if XY subsequently reports the exact target.
        await setState("pending", "XY accepted the update but readback has not verified it yet.");
        report.waiting++;
        continue;
      }
      await setState("verified", null);
      report.verified++;
      await db.from("system_activity_logs").insert({
        action: "xy_slot_product_change",
        entity_type: "machine_xy_layout",
        entity_id: item.machine_id,
        entity_label: item.vms_machine_id,
        summary: `Queued XY change for lane ${item.slot_code} verified after reconnect`,
        metadata: {
          route_id: item.route_id,
          route_stop_id: item.route_stop_id,
          slot_code: item.slot_code,
          selected_product_id: item.target_product_id,
          vms_machine_id: item.vms_machine_id,
          queued: true,
          smart_route_swap: item.smart_route_swap,
          verified: true,
        },
      });
    } catch (cause) {
      try { await setState("pending", errorText(cause)); } catch (settleError) { console.warn("[xy-product-retry] Queue settlement failed",settleError); }
      report.errors++;
    }
  }
  return report;
}
