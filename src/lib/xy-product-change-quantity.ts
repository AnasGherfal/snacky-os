/**
 * Changing a product label does not mean changing the physical stock count.
 * The current XY lane count is preserved unless the operator actually enters
 * a new final count. Smart Route replacements are different: the old product
 * must have been returned, so a new lane starts empty unless explicitly counted.
 */
export function resolveXyProductChangeQuantity(input: {
  currentStockQty: number | null;
  explicitFinalQty?: unknown;
  smartRouteSwap: boolean;
}): { targetStockQty: number; quantityEdited: boolean; stockPreserved: boolean } {
  const quantityEdited = input.explicitFinalQty !== undefined && input.explicitFinalQty !== null;
  if (quantityEdited && (
    typeof input.explicitFinalQty !== "number"
    || !Number.isSafeInteger(input.explicitFinalQty)
    || input.explicitFinalQty < 0
  )) {
    throw new Error("Enter a valid whole-number final quantity, including zero if empty.");
  }

  const current = input.currentStockQty;
  if (!input.smartRouteSwap && (current === null || !Number.isSafeInteger(current) || current < 0)) {
    throw new Error("XY did not report a reliable current quantity. Refresh XY before changing this product.");
  }

  return {
    targetStockQty: quantityEdited
      ? input.explicitFinalQty as number
      : input.smartRouteSwap ? 0 : current as number,
    quantityEdited,
    stockPreserved: !input.smartRouteSwap && !quantityEdited,
  };
}

export function isSafeStockPreservingQueuedRelabel(item: {
  previous_stock_qty: number;
  target_stock_qty: number;
  smart_route_swap: boolean;
  physical_change_confirmed: boolean;
  lane_disabled_confirmed: boolean;
  zero_stock_relabel: boolean;
}) {
  return item.zero_stock_relabel === false
    && item.smart_route_swap === false
    && item.physical_change_confirmed === false
    && item.lane_disabled_confirmed === false
    && Number.isSafeInteger(item.previous_stock_qty)
    && item.previous_stock_qty >= 0
    && item.target_stock_qty === item.previous_stock_qty;
}

/** A relabel never owns the stock count after it has landed. A later sale or
 * refill may legitimately change that count. Explicit quantity edits remain
 * strict. This decision is read-only: it never authorizes a new remote write. */
export function queuedProductReadbackMatches(
  item: { target_vms_product_id: string; target_price_lyd: number; target_stock_qty: number },
  lane: { vmsProductId: string | null; priceLyd: number | null; currentQty: number | null; capacity: number | null },
  preservesStock: boolean,
) {
  return lane.vmsProductId === item.target_vms_product_id
    && lane.priceLyd !== null && Number.isFinite(lane.priceLyd) && lane.priceLyd > 0
    && Math.abs(lane.priceLyd - Number(item.target_price_lyd)) < 0.001
    && lane.currentQty !== null && Number.isSafeInteger(lane.currentQty) && lane.currentQty >= 0
    && lane.capacity !== null && Number.isSafeInteger(lane.capacity) && lane.capacity > 0 && lane.currentQty <= lane.capacity
    && (preservesStock || lane.currentQty === item.target_stock_qty);
}

/** HTTP/network failures do not establish whether a command reached XY. */
export function isRetryableXyProductResponse(response: { httpStatus: number; message?: string | null }) {
  return response.httpStatus === 408 || response.httpStatus === 425 || response.httpStatus === 429
    || response.httpStatus >= 500
    || /设备不在线|device\s*(?:is\s*)?offline|machine\s*(?:is\s*)?offline|not\s+online|timeout|temporar(?:y|ily)|try again|busy/i.test(String(response.message ?? ""));
}

/** Recover a label/price change using the current count, never an old target
 * count. Call only after validating that this is still the latest authorized
 * change for the physical lane. Unknown third-party SKUs are not overwritten. */
export function stockPreservingRecoveryQuantity(
  item: {previous_vms_product_id:string;target_vms_product_id:string;target_price_lyd:number},
  lane: {vmsProductId:string|null;priceLyd:number|null;currentQty:number|null;capacity:number|null},
): number|null {
  if(!lane.vmsProductId || (lane.vmsProductId!==item.previous_vms_product_id && lane.vmsProductId!==item.target_vms_product_id)
     || /^(?:0+|null|undefined)$/i.test(lane.vmsProductId)
     || lane.currentQty===null || !Number.isSafeInteger(lane.currentQty)||lane.currentQty<0
     || lane.capacity===null || !Number.isSafeInteger(lane.capacity)||lane.capacity<=0||lane.currentQty>lane.capacity
     || lane.priceLyd===null||!Number.isFinite(lane.priceLyd)||lane.priceLyd<=0
     || !Number.isFinite(Number(item.target_price_lyd))||Number(item.target_price_lyd)<=0) return null;
  return lane.currentQty;
}
