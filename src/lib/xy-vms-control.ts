import "server-only";
import { buildXySign, callXyApi, getXyVmsConfig, normalizeXyApiResponse } from "@/lib/xy-vms-api";
import { buildXySlotProductWriteParams, XY_SLOT_PRODUCT_WRITE_ENDPOINT } from "@/lib/xy-slot-write-contract";
import { classifyXyLane, normalizeXyLiveSelection } from "@/lib/xy-vms-data";

type JsonRecord = Record<string, unknown>;

export type XySlotState = {
  slotCode: string;
  vmsProductId: string | null;
  productName: string | null;
  imageUrl?: string | null;
  priceLyd: number | null;
  currentQty: number | null;
  capacity: number | null;
  vendorUnassigned?: boolean;
};

function rowsFromData(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.filter((row) => row && typeof row === "object") as JsonRecord[];
  if (value && typeof value === "object") {
    const record = value as JsonRecord;
    for (const key of ["data", "rows", "list", "items", "records"]) {
      if (Array.isArray(record[key])) return rowsFromData(record[key]);
    }
  }
  return [];
}

export async function readXyMachineLayout(vmsMachineId: string): Promise<XySlotState[]> {
  const config = getXyVmsConfig();
  const response = await callXyApi<unknown>("queryMachineHdGoodPlus", {
    shbh: config.merchantId,
    jqbh: vmsMachineId,
  });

  return rowsFromData(response.data)
    .map(raw => {
      const slot = normalizeXyLiveSelection(raw);
      // Preserve the same raw vendor classification used by stock import.
      // Do not infer unassigned status from the selection's number or quantity.
      return { ...slot, vendorUnassigned: classifyXyLane(raw).kind === "placeholder" && (!slot.productName || /^(?:0+|null|undefined)$/i.test(String(slot.vmsProductId ?? "").trim())) };
    })
    .filter((row) => row.slotCode);
}

export async function setXySlotProduct(args: {
  vmsMachineId: string;
  slotCode: string;
  vmsProductId: string;
  priceLyd: number;
  stockQty: number;
}) {
  const config = getXyVmsConfig();
  if (!config.ready) throw new Error(`XY VMS API is not ready: ${config.missing.join(", ")}.`);

  const businessParams = buildXySlotProductWriteParams({
    merchantId: config.merchantId,
    vmsMachineId: args.vmsMachineId,
    slotCode: args.slotCode,
    vmsProductId: args.vmsProductId,
    priceLyd: args.priceLyd,
    stockQty: args.stockQty,
  });
  const timestamp = Date.now().toString().padStart(13, "0");
  const body = config.includeAuthFields
    ? {
        key: config.key,
        timestamp,
        sign: buildXySign(config.secret, timestamp, businessParams),
        ...businessParams,
      }
    : businessParams;

  const response = await fetch(`${config.baseUrl}/${XY_SLOT_PRODUCT_WRITE_ENDPOINT}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(config.timeoutMs),
  });

  const responseText = await response.text();
  let parsed: JsonRecord = {};
  try {
    parsed = responseText ? normalizeXyApiResponse(JSON.parse(responseText)) as JsonRecord : {};
  } catch {
    parsed = { message: responseText.slice(0, 300) };
  }

  const nestedData = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data as JsonRecord : {};
  const code = parsed.code ?? parsed.status ?? parsed.statusCode ?? null;
  const message = String(parsed.message ?? parsed.msg ?? nestedData.msg ?? "").trim() || null;
  return {
    httpStatus: response.status,
    httpOk: response.ok,
    accepted: response.ok && String(code ?? "") === "1",
    code,
    message,
  };
}

export async function verifyXySlot(args: {
  vmsMachineId: string;
  slotCode: string;
  expectedVmsProductId: string;
  expectedPriceLyd: number;
  expectedStockQty: number;
}) {
  let lastState: XySlotState | null = null;
  for (const delayMs of [0, 800, 1600, 2600]) {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const layout = await readXyMachineLayout(args.vmsMachineId);
    const matching = layout.filter((row) => Number(row.slotCode) === Number(args.slotCode));
    lastState = matching.length === 1 && matching[0].slotCode === args.slotCode ? matching[0] : null;
    if (!lastState || lastState.capacity === null || lastState.capacity <= 0 || lastState.currentQty === null || lastState.currentQty > lastState.capacity) continue;

    const productMatches = String(lastState.vmsProductId ?? "") === String(args.expectedVmsProductId);
    const priceMatches = lastState.priceLyd !== null && Math.abs(lastState.priceLyd - args.expectedPriceLyd) < 0.001;
    const stockMatches = lastState.currentQty !== null && Number(lastState.currentQty) === Number(args.expectedStockQty);
    if (productMatches && priceMatches && stockMatches) return { verified: true, state: lastState };
  }
  return { verified: false, state: lastState };
}
