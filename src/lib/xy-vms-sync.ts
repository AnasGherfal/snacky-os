import "server-only";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity-log";
import { shouldLogXySyncStart, shouldLogXySyncFinish } from "@/lib/xy-vms-activity-policy";
import type { UserProfile } from "@/lib/auth";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { XyApiError, assertXyVmsReady, buildXyRequestDebug, callXyApi, callXyApiRaw, getXyVmsConfig, type XyApiRawResult, type XyRequestDebug, type XyVmsConfig, type XyVmsEndpoint, type XyVmsParams } from "@/lib/xy-vms-api";
import { classifyXyLane, xyProductIdentity } from "@/lib/xy-vms-data";
import { assessXyLaneSnapshot, canCarryForwardVerifiedXyLane } from "@/lib/xy-vms-safety";

type SupabaseServer = NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
type SyncRunStatus = "running" | "completed" | "completed_with_warnings" | "failed";
type SyncType = "machines" | "products" | "machine_goods" | "machine_status" | "test_official" | "test_unsigned" | "all";
type JsonRecord = Record<string, unknown>;

type SyncOptions = {
  profile?: UserProfile | null;
};

type RoutePlanningRefreshOptions = SyncOptions & {
  stockMaxAgeMs?: number;
  productMaxAgeMs?: number;
  machineMaxAgeMs?: number;
};

type RoutePlanningRefreshOutcome = "refreshed" | "already_fresh" | "in_progress" | "unavailable" | "failed";

class XySyncAlreadyRunningError extends Error {
  constructor() {
    super("An XY synchronization is already running.");
    this.name = "XySyncAlreadyRunningError";
  }
}

type SyncContext = {
  supabase: SupabaseServer;
  profile?: UserProfile | null;
  config: XyVmsConfig;
  syncRunId: string;
  capturedAt: string;
};

type SyncStats = {
  rowCount: number;
  rowsImported: number;
  rowsUpdated: number;
  rowsSkipped: number;
  errors: string[];
  responseSummary: JsonRecord;
};

type ProductReference = {
  id: string;
  sku?: string | null;
  barcode?: string | null;
  name?: string | null;
};

type MappingReference = {
  id: string;
  vms_product_id?: string | null;
  vms_product_name?: string | null;
  product_id?: string | null;
  match_status?: string | null;
  vms_third_party_product_id?: string | null;
  vms_barcode?: string | null;
};

type LocationReference = {
  id: string;
  name: string;
};

type MachineReference = {
  id: string;
  machine_code: string;
  vms_machine_id: string | null;
};

type XyMachineReference = {
  id: string;
  name: string;
  machine_code: string;
  vms_machine_id: string;
};

type PendingProductMappingWrite = {
  order: number;
  row: JsonRecord;
  productId: string | null;
  machine: XyMachineReference;
};

type MachineSlotReference = {
  id: string;
  machine_id: string;
  slot_code: string;
  product_id: string;
  capacity: number;
  min_qty: number;
  par_qty: number;
};

type ProductResolver = {
  productsById: Map<string, ProductReference>;
  productsBySku: Map<string, ProductReference>;
  productsByBarcode: Map<string, ProductReference>;
  productsByName: Map<string, ProductReference>;
  mappingsByKey: Map<string, MappingReference>;
};

function emptyStats(): SyncStats {
  return {
    rowCount: 0,
    rowsImported: 0,
    rowsUpdated: 0,
    rowsSkipped: 0,
    errors: [],
    responseSummary: {},
  };
}

function mergeStats(target: SyncStats, source: SyncStats) {
  target.rowCount += source.rowCount;
  target.rowsImported += source.rowsImported;
  target.rowsUpdated += source.rowsUpdated;
  target.rowsSkipped += source.rowsSkipped;
  target.errors.push(...source.errors);
  target.responseSummary = { ...target.responseSummary, ...source.responseSummary };
}

function normalizeKey(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

function text(row: JsonRecord, key: string) {
  const value = row[key];
  return value === null || value === undefined ? "" : String(value).trim();
}

function firstText(row: JsonRecord, keys: string[]) {
  for (const key of keys) {
    const value = text(row, key);
    if (value) return value;
  }
  return "";
}

function numberValue(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = Number(raw.replace(/[^\d.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function integerValue(value: unknown) {
  const parsed = numberValue(value);
  return parsed === null ? null : Math.max(0, Math.floor(parsed));
}

function parseDate(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function singleNumericText(value: string) {
  return /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : null;
}

function safeErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return String(error ?? "Unknown error");
}

function redactXyString(value: string, config: XyVmsConfig) {
  let redacted = value;
  [
    [config.secret, config.maskedSecret],
    [config.key, config.maskedKey],
  ].forEach(([raw, masked]) => {
    if (raw) redacted = redacted.split(raw).join(masked);
  });
  return redacted;
}

function sanitizeForLog<T>(value: T, config: XyVmsConfig): T {
  if (typeof value === "string") return redactXyString(value, config) as T;
  try {
    const serialized = JSON.stringify(value);
    return serialized ? (JSON.parse(redactXyString(serialized, config)) as T) : value;
  } catch {
    return value;
  }
}

function sanitizeStatsForLog(stats: SyncStats, config: XyVmsConfig): SyncStats {
  return {
    ...stats,
    errors: stats.errors.map((error) => redactXyString(error, config)),
    responseSummary: sanitizeForLog(stats.responseSummary, config),
  };
}

function arrayify(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.filter((item) => item && typeof item === "object") as JsonRecord[];
  if (value && typeof value === "object") {
    const record = value as JsonRecord;
    for (const key of ["list", "rows", "items", "records", "data"]) {
      if (Array.isArray(record[key])) return arrayify(record[key]);
    }
    return [record];
  }
  return [];
}

function summarizeRawResponse(endpoint: XyVmsEndpoint, result: XyApiRawResult): JsonRecord {
  const rows = arrayify(result.response.data);
  return {
    endpoint,
    requestDebug: result.requestDebug,
    httpStatus: result.httpStatus,
    xyCode: result.response.code ?? null,
    message: result.response.message ?? null,
    dataRowCount: rows.length,
    sampleRows: rows.slice(0, 3),
    requestSigned: result.requestSigned,
  };
}

function failedEndpointSummary(endpoint: XyVmsEndpoint, error: unknown, requestDebug?: XyRequestDebug): JsonRecord {
  return {
    endpoint,
    requestDebug: error instanceof XyApiError ? error.requestDebug ?? requestDebug ?? null : requestDebug ?? null,
    httpStatus: error instanceof XyApiError ? error.status ?? null : null,
    xyCode: error instanceof XyApiError ? error.code ?? error.response?.code ?? null : null,
    message: error instanceof XyApiError ? error.response?.message ?? error.message : safeErrorMessage(error),
    dataRowCount: 0,
    sampleRows: [],
  };
}

function summaryRowCount(summary: JsonRecord) {
  const value = Number(summary.dataRowCount ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function summaryCode(summary: JsonRecord) {
  return String(summary.xyCode ?? "");
}

function summaryMessage(summary: JsonRecord) {
  return String(summary.message ?? "");
}

function summaryHttpOk(summary: JsonRecord) {
  const status = Number(summary.httpStatus ?? 0);
  return status >= 200 && status < 300;
}

function looksLikeAuthSignFailure(summary: JsonRecord) {
  const value = `${summaryCode(summary)} ${summaryMessage(summary)}`.toLowerCase();
  return ["auth", "author", "key", "secret", "sign", "signature", "timestamp", "encrypt", "token", "permission"].some((word) => value.includes(word));
}

function officialAuthFailureMessage(summary: JsonRecord) {
  return looksLikeAuthSignFailure(summary) ? "XY signature/key authentication failed. Check key, secret, timestamp, and reqData." : null;
}

function assertUnsignedTestReady(config: XyVmsConfig) {
  const missing = [
    config.enabled ? "" : "XY_VMS_ENABLED=true",
    config.baseUrl ? "" : "XY_VMS_BASE_URL",
    config.merchantId ? "" : "XY_VMS_MERCHANT_ID",
  ].filter(Boolean);
  if (missing.length) throw new Error(`XY VMS API is not ready: ${missing.join(", ")}.`);
}

function detailImages(row: JsonRecord) {
  const raw = row.fjgg ?? row.detail_images ?? row.images;
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    return trimmed.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function productKey(vmsProductId: string, vmsProductName: string) {
  return `${normalizeKey(vmsProductId)}::${normalizeKey(vmsProductName)}`;
}

function mappingProductName(row: JsonRecord) {
  const identity = xyProductIdentity(row);
  return identity.productName || identity.vmsProductId || identity.thirdPartyProductId || identity.barcode || "Unknown XY product";
}

function mappingWriteKey(row: JsonRecord) {
  const identity = xyProductIdentity(row);
  return productKey(identity.vmsProductId, mappingProductName(row));
}

function addMappingReference(resolver: ProductResolver, mapping: MappingReference) {
  const vmsProductId = String(mapping.vms_product_id ?? "");
  const vmsProductName = String(mapping.vms_product_name ?? "");
  if (vmsProductId || vmsProductName) resolver.mappingsByKey.set(productKey(vmsProductId, vmsProductName), mapping);
  if (vmsProductId) resolver.mappingsByKey.set(productKey(vmsProductId, ""), mapping);
  if (vmsProductName) resolver.mappingsByKey.set(productKey("", vmsProductName), mapping);
}

function findMapping(resolver: ProductResolver, vmsProductId: string, vmsProductName: string) {
  if (vmsProductId.trim()) {
    return resolver.mappingsByKey.get(productKey(vmsProductId, vmsProductName)) ??
      resolver.mappingsByKey.get(productKey(vmsProductId, "")) ?? null;
  }
  return null;
}

function addProductReference(resolver: ProductResolver, product: ProductReference) {
  resolver.productsById.set(product.id, product);
  const skuKey = normalizeKey(product.sku);
  const barcodeKey = normalizeKey(product.barcode);
  const nameKey = normalizeKey(product.name);
  if (skuKey) resolver.productsBySku.set(skuKey, product);
  if (barcodeKey) resolver.productsByBarcode.set(barcodeKey, product);
  if (nameKey) resolver.productsByName.set(nameKey, product);
}

function findProduct(resolver: ProductResolver, row: JsonRecord) {
  const identity = xyProductIdentity(row);
  if (!identity.vmsProductId) return null;
  const mapping = findMapping(resolver, identity.vmsProductId, identity.productName);
  if (mapping?.product_id && mapping.match_status === "confirmed") {
    return resolver.productsById.get(mapping.product_id) ?? { id: mapping.product_id };
  }
  // A lane observation is not authoritative evidence for a new catalog identity.
  // The official catalog import resolves unique IDs/SKUs/barcodes atomically.
  return null;
}

async function loadProductResolver(supabase: SupabaseServer): Promise<ProductResolver> {
  const resolver: ProductResolver = {
    productsById: new Map(),
    productsBySku: new Map(),
    productsByBarcode: new Map(),
    productsByName: new Map(),
    mappingsByKey: new Map(),
  };

  const [{ data: products, error: productsError }, { data: mappings, error: mappingsError }] = await Promise.all([
    supabase.from("products").select("id, sku, barcode, name"),
    supabase.from("vms_product_mappings").select("id, vms_product_id, vms_product_name, product_id, match_status, vms_third_party_product_id, vms_barcode"),
  ]);

  if (productsError) throw new Error(`Could not load Snacky products: ${productsError.message}`);
  if (mappingsError) throw new Error(`Could not load VMS product mappings: ${mappingsError.message}`);

  const productRows = (products ?? []) as ProductReference[];
  const mappingRows = (mappings ?? []) as MappingReference[];

  productRows.forEach((product) => addProductReference(resolver, product));

  mappingRows.forEach((mapping) => addMappingReference(resolver, mapping));
  return resolver;
}

async function upsertXyProductMapping({
  supabase,
  resolver,
  row,
  productId,
  machine,
  capturedAt,
  syncRunId,
}: {
  supabase: SupabaseServer;
  resolver: ProductResolver;
  row: JsonRecord;
  productId: string | null;
  machine?: { id: string; vms_machine_id: string; name: string } | null;
  capturedAt: string;
  syncRunId: string;
}) {
  const identity = xyProductIdentity(row);
  const vmsProductName = mappingProductName(row);
  const existing = findMapping(resolver, identity.vmsProductId, vmsProductName);
  const matchStatus = productId ? "confirmed" : existing?.match_status === "ignored" ? "ignored" : "needs_review";
  const payload = {
    vms_product_id: identity.vmsProductId || null,
    vms_product_name: existing?.vms_product_name || vmsProductName,
    vms_third_party_product_id: identity.thirdPartyProductId || null,
    vms_barcode: identity.barcode || null,
    vms_image_url: identity.imageUrl || null,
    product_id: productId,
    match_status: matchStatus,
    vms_selling_price_lyd: identity.sellingPrice !== null && identity.sellingPrice >= 0 ? identity.sellingPrice : null,
    vms_cost_price_lyd: identity.costPrice !== null && identity.costPrice >= 0 ? identity.costPrice : null,
    latest_machine_id: machine?.id ?? null,
    latest_vms_machine_id: machine?.vms_machine_id ?? null,
    latest_machine_name: machine?.name ?? null,
    last_seen_at: capturedAt,
    vms_raw_metadata: { provider: "xy", sync_run_id: syncRunId, raw: row },
    updated_at: new Date().toISOString(),
  };

  if (existing?.id) {
    // Catalog identity, cost and catalog selling price are not lane observations.
    // Never let missing lane fields erase catalog metadata or an ignored/reviewed mapping.
    const updatePayload = machine ? {
      latest_machine_id: machine.id,
      latest_vms_machine_id: machine.vms_machine_id,
      latest_machine_name: machine.name,
      updated_at: new Date().toISOString(),
    } : payload;
    const { data, error } = await supabase
      .from("vms_product_mappings")
      .update(updatePayload)
      .eq("id", existing.id)
      .select("id, vms_product_id, vms_product_name, product_id, match_status, vms_third_party_product_id, vms_barcode")
      .maybeSingle();
    if (error) throw new Error(`Could not update VMS product mapping ${vmsProductName}: ${error.message}`);
    const mapping = data ?? { ...existing, ...payload };
    addMappingReference(resolver, mapping);
    return { action: "updated" as const, mapping };
  }

  const { data, error } = await supabase
    .from("vms_product_mappings")
    .insert({ ...payload, created_at: capturedAt })
    .select("id, vms_product_id, vms_product_name, product_id, match_status, vms_third_party_product_id, vms_barcode")
    .maybeSingle();

  if (error) throw new Error(`Could not create VMS product mapping ${vmsProductName}: ${error.message}`);
  if (data) addMappingReference(resolver, data);
  return { action: "created" as const, mapping: data };
}

const XY_PRODUCT_IMAGE_HOST = "wc.xyvend.cn";
const XY_PRODUCT_IMAGE_PORT = "8086";
const XY_PRODUCT_IMAGE_PREFIX = "/spImg/";
const XY_PRODUCT_IMAGE_BUCKET = "product-images";
const XY_PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

function isAllowedXyProductImageUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:"
      && url.hostname === XY_PRODUCT_IMAGE_HOST
      && url.port === XY_PRODUCT_IMAGE_PORT
      && url.pathname.startsWith(XY_PRODUCT_IMAGE_PREFIX);
  } catch {
    return false;
  }
}

function xyProductImageSourceExtension(sourceUrl: string) {
  const match = new URL(sourceUrl).pathname.match(/\.([a-z0-9]{2,5})$/i);
  return match?.[1]?.toLowerCase() || "";
}

function xyProductImageContentType(contentType: string, sourceUrl: string) {
  const normalizedType = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalizedType.startsWith("image/")) return normalizedType;
  const extension = xyProductImageSourceExtension(sourceUrl);
  if (extension === "avif") return "image/avif";
  if (extension === "webp") return "image/webp";
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  return "";
}

function xyProductImageExtension(contentType: string, sourceUrl: string) {
  const normalizedType = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalizedType === "image/png") return "png";
  if (normalizedType === "image/webp") return "webp";
  if (normalizedType === "image/avif") return "avif";
  if (normalizedType === "image/jpeg" || normalizedType === "image/jpg") return "jpg";
  return xyProductImageSourceExtension(sourceUrl) || "img";
}

async function cacheXyProductImage(supabase: SupabaseServer, productId: string, sourceUrl: string) {
  if (!isAllowedXyProductImageUrl(sourceUrl)) {
    throw new Error("XY product image URL is not on the approved XY image host.");
  }

  const response = await fetch(sourceUrl, {
    redirect: "follow",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw new Error(`XY product image returned HTTP ${response.status}.`);
  }

  const rawContentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const contentType = xyProductImageContentType(rawContentType, sourceUrl);
  if (!contentType) {
    throw new Error(`XY product image returned unsupported content type ${rawContentType || "unknown"}.`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > XY_PRODUCT_IMAGE_MAX_BYTES) {
    throw new Error(`XY product image size ${bytes.byteLength} bytes is invalid.`);
  }

  const extension = xyProductImageExtension(contentType, sourceUrl);
  const path = `xy/${productId}.${extension}`;
  const { error: uploadError } = await supabase.storage
    .from(XY_PRODUCT_IMAGE_BUCKET)
    .upload(path, bytes, {
      contentType,
      cacheControl: "31536000",
      upsert: true,
    });
  if (uploadError) {
    throw new Error(`Could not cache XY product image: ${uploadError.message}`);
  }

  return supabase.storage.from(XY_PRODUCT_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

async function insertChunks(supabase: SupabaseServer, table: string, rows: JsonRecord[], chunkSize = 200) {
  for (let index = 0; index < rows.length; index += chunkSize) {
    const chunk = rows.slice(index, index + chunkSize);
    const { error } = await supabase.from(table).insert(chunk);
    if (error) throw new Error(`Could not insert ${table} rows: ${error.message}`);
  }
}

function syncRunStatus(stats: SyncStats): SyncRunStatus {
  if (!stats.errors.length) return "completed";
  if (stats.rowCount === 0 && stats.rowsImported === 0 && stats.rowsUpdated === 0) return "failed";
  return "completed_with_warnings";
}

async function createSyncRun(supabase: SupabaseServer, syncType: SyncType, profile: UserProfile | null | undefined, config: XyVmsConfig) {
  const { data, error } = await supabase
    .from("vms_sync_runs")
    .insert({
      provider: "xy",
      sync_type: syncType,
      status: "running",
      endpoint: syncType === "all" ? "sync_all" : null,
      merchant_id_masked: config.maskedMerchantId,
      requested_by: profile?.team_member_id ?? null,
      request_summary: {
        provider: "xy",
        sync_type: syncType,
        base_url: config.baseUrl,
        merchant_id: config.maskedMerchantId,
        key: config.maskedKey,
        secret: config.maskedSecret,
        signing_mode: config.signingMode,
      },
    })
    .select("id")
    .single();

  if (error?.code === "23505") throw new XySyncAlreadyRunningError();
  if (error || !data?.id) throw new Error(`Could not create XY sync run: ${error?.message ?? "missing id"}`);

  // Each automatic start is already durable in vms_sync_runs (status=running).
  // Preserve activity timeline for user-triggered runs, not duplicate cron noise.
  if (shouldLogXySyncStart(profile)) {
    await logActivity({
      profile,
      action: "xy_vms_sync_started",
      entityType: "vms_sync",
      entityId: data.id,
      entityLabel: `XY ${syncType}`,
      metadata: { sync_type: syncType, provider: "xy", merchant_id: config.maskedMerchantId },
      summary: `Started XY VMS ${syncType.replaceAll("_", " ")} sync`,
    });
  }

  return data.id as string;
}

async function finishSyncRun({
  supabase,
  profile,
  syncRunId,
  syncType,
  status,
  stats,
  message,
}: {
  supabase: SupabaseServer;
  profile?: UserProfile | null;
  syncRunId: string;
  syncType: SyncType;
  status: SyncRunStatus;
  stats: SyncStats;
  message: string;
}) {
  const { error } = await supabase
    .from("vms_sync_runs")
    .update({
      status,
      row_count: stats.rowCount,
      rows_imported: stats.rowsImported,
      rows_updated: stats.rowsUpdated,
      rows_skipped: stats.rowsSkipped,
      error_count: stats.errors.length,
      message,
      response_summary: stats.responseSummary,
      errors: stats.errors,
      completed_at: new Date().toISOString(),
    })
    .eq("id", syncRunId);

  if (error) console.error("[xy-vms] Failed to update sync run", error);

  // vms_sync_runs retains all successes. Preserve warning/failure events,
  // user-triggered activity and any outcome whose canonical update failed.
  if (shouldLogXySyncFinish(profile, status, Boolean(error))) {
    await logActivity({
      profile,
      action: status === "failed" ? "xy_vms_sync_failed" : "xy_vms_sync_completed",
      entityType: "vms_sync",
      entityId: syncRunId,
      entityLabel: `XY ${syncType}`,
      afterData: { status, ...stats, errors: stats.errors.slice(0, 25) },
      metadata: { sync_type: syncType, provider: "xy" },
      summary: message,
    });
  }
}

function revalidateXyPages() {
  [
    "/admin/vms-api",
    "/dashboard",
    "/machines",
    "/machines-dashboard",
    "/products",
    "/vms-mappings",
    "/refills",
    "/routes/new",
    "/inventory-dashboard",
  ].forEach((path) => revalidatePath(path));
}

async function runXySync(syncType: SyncType, options: SyncOptions, work: (context: SyncContext) => Promise<SyncStats>) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) throw new Error("Supabase is not configured.");

  const profile = options.profile ?? null;
  const config = getXyVmsConfig();
  const syncRunId = await createSyncRun(supabase, syncType, profile, config);

  try {
    if (syncType === "test_unsigned") assertUnsignedTestReady(config);
    else assertXyVmsReady(config);
    const stats = await work({
      supabase,
      profile,
      config,
      syncRunId,
      capturedAt: new Date().toISOString(),
    });
    const safeStats = sanitizeStatsForLog(stats, config);
    const status = syncRunStatus(safeStats);
    const message =
      status === "completed"
        ? `Completed XY VMS ${syncType.replaceAll("_", " ")} sync`
        : status === "failed"
          ? `XY VMS ${syncType.replaceAll("_", " ")} sync failed`
          : `Completed XY VMS ${syncType.replaceAll("_", " ")} sync with warnings`;
    await finishSyncRun({ supabase, profile, syncRunId, syncType, status, stats: safeStats, message });
    revalidateXyPages();
    return { syncRunId, status, ...safeStats };
  } catch (error) {
    const stats = emptyStats();
    stats.errors.push(safeErrorMessage(error));
    const safeStats = sanitizeStatsForLog(stats, config);
    await finishSyncRun({
      supabase,
      profile,
      syncRunId,
      syncType,
      status: "failed",
      stats: safeStats,
      message: `XY VMS ${syncType.replaceAll("_", " ")} sync failed`,
    });
    revalidateXyPages();
    return { syncRunId, status: "failed" as const, ...safeStats };
  }
}

async function ensureLocations(supabase: SupabaseServer, rows: JsonRecord[]) {
  const names = Array.from(new Set(rows.map((row) => text(row, "dwmc")).filter(Boolean)));
  const locations = new Map<string, LocationReference>();
  if (!names.length) return locations;

  const { data: existing, error } = await supabase
    .from("locations")
    .select("id, name")
    .in("name", names);
  if (error) throw new Error(`Could not load locations for XY machines: ${error.message}`);
  ((existing ?? []) as LocationReference[]).forEach((location) => locations.set(location.name, location));

  const missing = names.filter((name) => !locations.has(name));
  if (missing.length) {
    const rowsByLocation = new Map(rows.map((row) => [text(row, "dwmc"), row]));
    const { data: inserted, error: insertError } = await supabase
      .from("locations")
      .insert(
        missing.map((name) => {
          const source = rowsByLocation.get(name) ?? {};
          return {
            name,
            location_type: "other",
            latitude: numberValue(source.dwwd),
            longitude: numberValue(source.dwjd),
            metadata: { source: "xy_vms", raw: source },
          };
        }),
      )
      .select("id, name");
    if (insertError) throw new Error(`Could not create locations from XY machines: ${insertError.message}`);
    ((inserted ?? []) as LocationReference[]).forEach((location) => locations.set(location.name, location));
  }

  return locations;
}

async function syncMachinesWork(context: SyncContext) {
  const stats = emptyStats();
  const response = await callXyApi("queryMachine", { shbh: context.config.merchantId });
  const rows = arrayify(response.data);
  stats.rowCount = rows.length;
  stats.responseSummary = { queryMachine: { code: response.code, message: response.message, rows: rows.length } };

  const locations = await ensureLocations(context.supabase, rows);
  const vmsIds = rows.map((row) => text(row, "jqbh")).filter(Boolean);
  const [{ data: byVms, error: byVmsError }, { data: byCode, error: byCodeError }] = await Promise.all([
    vmsIds.length
      ? context.supabase.from("machines").select("id, machine_code, vms_machine_id").in("vms_machine_id", vmsIds)
      : Promise.resolve({ data: [], error: null }),
    vmsIds.length
      ? context.supabase.from("machines").select("id, machine_code, vms_machine_id").in("machine_code", vmsIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (byVmsError) throw new Error(`Could not load machines by VMS ID: ${byVmsError.message}`);
  if (byCodeError) throw new Error(`Could not load machines by code: ${byCodeError.message}`);

  const existingByVms = new Map(((byVms ?? []) as MachineReference[]).map((machine) => [machine.vms_machine_id, machine]));
  const existingByCode = new Map(((byCode ?? []) as MachineReference[]).map((machine) => [machine.machine_code, machine]));

  for (const row of rows) {
    const vmsMachineId = text(row, "jqbh");
    if (!vmsMachineId) {
      stats.rowsSkipped += 1;
      stats.errors.push("XY machine row was missing jqbh.");
      continue;
    }

    const locationName = text(row, "dwmc");
    const location = locationName ? locations.get(locationName) : null;
    const machineName = text(row, "jqmc") || locationName || `XY Machine ${vmsMachineId}`;
    const machineType = firstText(row, ["jqlx", "jqlb"]) ? `Xingyuan ${firstText(row, ["jqlx", "jqlb"])}` : "Xingyuan vending";
    const payload = {
      vms_machine_id: vmsMachineId,
      name: machineName,
      machine_type: machineType,
      location_id: location?.id ?? null,
      vms_provider: "xy",
      vms_category: text(row, "jqlb") || null,
      vms_type: text(row, "jqlx") || null,
      vms_location_name: locationName || null,
      vms_longitude: numberValue(row.dwjd),
      vms_latitude: numberValue(row.dwwd),
      vms_online_status: text(row, "wlzt") || null,
      vms_raw_metadata: { provider: "xy", sync_run_id: context.syncRunId, raw: row },
      vms_last_synced_at: context.capturedAt,
      updated_at: new Date().toISOString(),
    };
    const existing = existingByVms.get(vmsMachineId) ?? existingByCode.get(vmsMachineId);

    if (existing?.id) {
      const { error } = await context.supabase.from("machines").update(payload).eq("id", existing.id);
      if (error) {
        stats.rowsSkipped += 1;
        stats.errors.push(`Machine ${vmsMachineId} update failed: ${error.message}`);
      } else {
        stats.rowsUpdated += 1;
      }
      continue;
    }

    const { data, error } = await context.supabase
      .from("machines")
      .insert({
        ...payload,
        machine_code: vmsMachineId,
        status: "active",
      })
      .select("id, machine_code, vms_machine_id")
      .maybeSingle();
    if (error || !data?.id) {
      stats.rowsSkipped += 1;
      stats.errors.push(`Machine ${vmsMachineId} create failed: ${error?.message ?? "missing id"}`);
    } else {
      existingByVms.set(vmsMachineId, data);
      existingByCode.set(vmsMachineId, data);
      stats.rowsImported += 1;
    }
  }

  return stats;
}

type XyCatalogImportResult = {
  vms_product_id: string;
  product_id: string | null;
  status: "created" | "linked" | "matched" | "archived" | "review";
  reason: string | null;
  image_needs_cache: boolean;
};

async function syncProductsWork(context: SyncContext) {
  const stats = emptyStats();
  const response = await callXyApi("queryGoodDetails", { shbh: context.config.merchantId });
  const rows = arrayify(response.data);
  if (!rows.length) throw new Error("XY returned an empty product catalog.");
  stats.rowCount = rows.length;
  const catalog = rows.map((row) => {
    const identity = xyProductIdentity(row);
    return {
      vms_product_id: identity.vmsProductId,
      name: identity.productName,
      external_id: identity.thirdPartyProductId || null,
      barcode: identity.barcode || null,
      image_url: identity.imageUrl || null,
      cost: identity.costPrice,
      selling: identity.sellingPrice,
      raw: row,
    };
  });
  const { data, error } = await context.supabase.rpc("snacky_import_xy_catalog_v1", {
    p_rows: catalog,
    p_run_id: context.syncRunId,
    p_captured_at: context.capturedAt,
  });
  if (error || !Array.isArray(data) || data.length !== catalog.length) {
    throw new Error("XY catalog import failed: " + (error?.message ?? "invalid import result"));
  }
  const results = data as XyCatalogImportResult[];
  const snapshots: JsonRecord[] = [];
  const images: Array<{ productId: string; sourceUrl: string }> = [];
  for (const [index, entry] of catalog.entries()) {
    const result = results[index];
    if (result.vms_product_id !== entry.vms_product_id) throw new Error("XY catalog import returned a mismatched identity.");
    if (result.status === "created") stats.rowsImported += 1;
    else if (result.product_id) stats.rowsUpdated += 1;
    else stats.rowsSkipped += 1;
    if (result.image_needs_cache && result.product_id && entry.image_url) {
      images.push({ productId: result.product_id, sourceUrl: entry.image_url });
    }
    snapshots.push({
      sync_run_id: context.syncRunId,
      vms_product_id: entry.vms_product_id || null,
      third_party_product_id: entry.external_id,
      product_id: result.product_id,
      product_name: entry.name || entry.vms_product_id || null,
      barcode: entry.barcode,
      selling_price_lyd: entry.selling,
      image_url: entry.image_url,
      detail_images: detailImages(entry.raw),
      raw_data: entry.raw,
      captured_at: context.capturedAt,
    });
  }
  // The ten-minute poll should not generate a full history of identical
  // catalogs. Preserve a full snapshot on a catalog change or at least every
  // eight hours, while recording every sync run and updating mappings each poll.
  const { data: latestSnapshot, error: latestSnapshotError } = await context.supabase
    .from("vms_product_catalog_snapshots").select("sync_run_id,captured_at")
    .order("captured_at", { ascending: false }).limit(1).maybeSingle();
  let shouldSnapshot = Boolean(latestSnapshotError || !latestSnapshot?.sync_run_id ||
    !completedRecently(latestSnapshot.captured_at, 8 * 60 * 60 * 1000) ||
    results.some((r) => r.status === "created" || r.status === "linked"));
  if (!shouldSnapshot && latestSnapshot?.sync_run_id) {
    const { data: previousRows, error: previousError } = await context.supabase
      .from("vms_product_catalog_snapshots").select("raw_data,product_id")
      .eq("sync_run_id", latestSnapshot.sync_run_id);
    const fingerprint = (raw: JsonRecord, productId: unknown) => JSON.stringify([
      xyProductIdentity(raw), detailImages(raw), productId ?? null,
    ]);
    const previous = (previousRows ?? []).map((r) => fingerprint((r.raw_data ?? {}) as JsonRecord, r.product_id)).sort();
    const current = snapshots.map((r) => fingerprint(r.raw_data as JsonRecord, r.product_id)).sort();
    shouldSnapshot = Boolean(previousError || JSON.stringify(previous) !== JSON.stringify(current));
  }
  if (shouldSnapshot) {
    await insertChunks(context.supabase, "vms_product_catalog_snapshots", snapshots);
    stats.rowsImported += snapshots.length;
  }
  // Only cache missing/changed images, with bounded parallelism. Catalog import
  // is already committed, so a picture failure cannot hide a new product.
  for (let i = 0; i < images.length; i += 5) {
    await Promise.all(images.slice(i, i + 5).map(async ({ productId, sourceUrl }) => {
      try {
        const imageUrl = await cacheXyProductImage(context.supabase, productId, sourceUrl);
        const { error: imageError } = await context.supabase.from("products")
          .update({ image_url: imageUrl }).eq("id", productId).eq("active", true);
        if (imageError) throw imageError;
      } catch (cause) {
        stats.errors.push("Could not cache XY product image " + productId + ": " + safeErrorMessage(cause));
      }
    }));
  }
  stats.responseSummary = {
    queryGoodDetails: { code: response.code, message: response.message, rows: rows.length },
    catalog_import: {
      created: results.filter((r) => r.status === "created").length,
      linked: results.filter((r) => r.status === "linked").length,
      review: results.filter((r) => r.status === "review").map((r) => ({ id: r.vms_product_id, reason: r.reason })),
      images_requested: images.length,
    },
  };
  return stats;
}

async function loadXyMachines(supabase: SupabaseServer) {
  const { data, error } = await supabase
    .from("machines")
    .select("id, name, machine_code, vms_machine_id")
    .not("vms_machine_id", "is", null)
    .order("name");
  if (error) throw new Error(`Could not load XY machines: ${error.message}`);
  const machines = ((data ?? []) as MachineReference[]).filter((machine): machine is XyMachineReference => Boolean(machine.vms_machine_id));
  if (!machines.length) throw new Error("No XY machines found. Run Sync Machines first.");
  return machines;
}

async function createStockImportBatch(context: SyncContext) {
  const { data, error } = await context.supabase
    .from("vms_import_batches")
    .insert({
      source_type: "api",
      file_name: "XY queryMachineHdGoodPlus",
      file_type: "api",
      sheet_name: "queryMachineHdGoodPlus",
      report_type: "stock",
      imported_by: context.profile?.team_member_id ?? null,
      status: "draft",
      row_count: 0,
      rows_imported: 0,
      rows_skipped: 0,
      notes: JSON.stringify({ provider: "xy", sync_run_id: context.syncRunId }),
    })
    .select("id")
    .single();
  if (error || !data?.id) throw new Error(`Could not create VMS API import batch: ${error?.message ?? "missing id"}`);
  return data.id as string;
}

async function finishStockImportBatch(
  context: SyncContext,
  batchId: string,
  stats: SyncStats,
  activationEligible: boolean,
) {
  const importedAt = new Date().toISOString();
  const status: "failed" | "partially_imported" | "imported" | "imported_with_warnings" =
    activationEligible && stats.rowsImported > 0
      ? (stats.errors.length ? "imported_with_warnings" : "imported")
      : stats.rowsImported > 0
        ? "partially_imported"
        : "failed";
  const shouldActivate = activationEligible && stats.rowsImported > 0;
  const { error } = await context.supabase
    .from("vms_import_batches")
    .update({
      status,
      is_active: shouldActivate,
      imported_at: importedAt,
      row_count: stats.rowCount,
      rows_imported: stats.rowsImported,
      rows_skipped: stats.rowsSkipped,
      error_count: stats.errors.length,
      errors: stats.errors,
      notes: JSON.stringify({ provider: "xy", sync_run_id: context.syncRunId, summary: stats.responseSummary }),
    })
    .eq("id", batchId);
  if (error) throw new Error(`Could not finalize VMS API import batch: ${error.message}`);

  if (!shouldActivate) return;

  const { data: activeBatches, error: activeBatchError } = await context.supabase
    .from("vms_import_batches")
    .select("id")
    .in("report_type", ["stock", "machine_stock_snapshot"])
    .in("status", ["imported", "imported_with_warnings", "partially_imported"])
    .eq("is_active", true)
    .is("deleted_at", null)
    .neq("id", batchId);
  if (activeBatchError) {
    console.warn("[xy-vms-sync] Could not load older active VMS stock batches", { batchId, error: activeBatchError });
    return;
  }

  const staleBatchIds = ((activeBatches ?? []) as Array<{ id?: string | null }>)
    .map((batch) => String(batch.id ?? "").trim())
    .filter(Boolean);
  if (!staleBatchIds.length) return;

  const { error: deactivateError } = await context.supabase
    .from("vms_import_batches")
    .update({ is_active: false })
    .in("id", staleBatchIds);
  if (deactivateError) {
    console.warn("[xy-vms-sync] Could not deactivate older active VMS stock batches", { batchId, staleBatchIds, error: deactivateError });
  }
}

async function syncMachineGoodsWork(context: SyncContext) {
  const stats = emptyStats();
  const machines = await loadXyMachines(context.supabase);
  const resolver = await loadProductResolver(context.supabase);
  const { data: displayedStockRows, error: displayedStockError } = await context.supabase
    .from("latest_vms_stock_by_slot")
    .select("machine_id,slot_code,vms_product_id,vms_product_name,product_id,current_qty,capacity,captured_at")
    .eq("source_provider", "xy")
    .limit(1000);
  if (displayedStockError) throw new Error(`Could not verify the currently displayed XY machine coverage: ${displayedStockError.message}`);
  const previouslyDisplayedMachineIds = new Set(
    (displayedStockRows ?? []).map((row) => String(row.machine_id ?? "")).filter(Boolean),
  );
  const verifiedSlotByKey = new Map(
    (displayedStockRows ?? []).map((row) => [
      `${String(row.machine_id ?? "")}:${String(row.slot_code ?? "")}`, row,
    ]),
  );
  const batchId = await createStockImportBatch(context);
  const snapshots: JsonRecord[] = [];
  const machineSlotUpserts: JsonRecord[] = [];
  const pendingMappingWrites = new Map<string, PendingProductMappingWrite>();
  const snapshotMachineIds = new Set<string>();
  let rowNumber = 0;
  let placeholderRows = 0;
  let invalidLaneRows = 0;
  let verifiedFallbackLaneRows = 0;
  const verifiedFallbackLanes: Array<{ machine: string; slot: string; verified_at: string | null }> = [];
  let successfulMachineFetches = 0;
  const failedMachineIds: string[] = [];

  const machineIds = machines.map((machine) => machine.id);
  const { data: existingSlots, error: existingSlotsError } = await context.supabase
    .from("machine_slots")
    .select("id, machine_id, slot_code, product_id, capacity, min_qty, par_qty")
    .in("machine_id", machineIds);
  if (existingSlotsError) throw new Error(`Could not load existing machine lanes: ${existingSlotsError.message}`);
  const existingSlotByKey = new Map(
    ((existingSlots ?? []) as MachineSlotReference[]).map((slot) => [`${slot.machine_id}:${slot.slot_code}`, slot]),
  );

  for (const machine of machines) {
    try {
      const response = await callXyApi("queryMachineHdGoodPlus", {
        shbh: context.config.merchantId,
        jqbh: machine.vms_machine_id,
      });
      successfulMachineFetches += 1;
      const rows = arrayify(response.data);
      stats.rowCount += rows.length;

      for (const row of rows) {
        rowNumber += 1;
        const lane = classifyXyLane(row);
        if (lane.kind === "placeholder") {
          placeholderRows += 1;
          stats.rowsSkipped += 1;
          continue;
        }
        if (lane.kind === "invalid") {
          // Vendor quantities can briefly exceed a reported capacity. Do not
          // invent a corrected quantity or freeze all other machines. A known
          // good value may be carried forward ONLY for the same product and
          // same capacity; its original timestamp remains visible as stale.
          const previous = verifiedSlotByKey.get(`${machine.id}:${lane.slotCode}`);
          if (canCarryForwardVerifiedXyLane({
            invalidReason: lane.reason,
            vmsProductId: lane.identity.vmsProductId,
            reportedCapacity: lane.capacity,
            previous,
          }) && previous) {
            verifiedFallbackLaneRows += 1;
            verifiedFallbackLanes.push({
              machine: machine.vms_machine_id,
              slot: lane.slotCode,
              verified_at: previous.captured_at,
            });
            stats.errors.push(`Machine ${machine.vms_machine_id} lane ${lane.slotCode}: XY reported impossible stock; retained an older verified value (NOT live).`);
            snapshots.push({
              import_batch_id: batchId,
              import_row_number: rowNumber,
              import_row_status: "imported",
              sync_run_id: context.syncRunId,
              source_provider: "xy",
              machine_id: machine.id,
              vms_machine_id: machine.vms_machine_id,
              slot_code: lane.slotCode,
              vms_product_id: previous.vms_product_id,
              vms_product_name: previous.vms_product_name,
              product_id: previous.product_id,
              current_qty: previous.current_qty,
              capacity: previous.capacity,
              captured_at: previous.captured_at,
              vms_selling_price_lyd: lane.identity.sellingPrice,
              metadata: {
                provider: "xy",
                freshness: "stale_verified_fallback",
                reason: lane.reason,
                xy_observed_quantity: lane.currentQty,
                xy_observed_capacity: lane.capacity,
                last_verified_at: previous.captured_at,
              },
            });
            snapshotMachineIds.add(machine.id);
            continue;
          }
          invalidLaneRows += 1;
          stats.rowsSkipped += 1;
          stats.errors.push(`Machine ${machine.vms_machine_id} lane ${lane.slotCode || rowNumber}: ${lane.reason}. No safe verified fallback exists.`);
          continue;
        }

        const identity = lane.identity;
        const product = findProduct(resolver, row);
        const productId = product?.id ?? null;
        const currentQty = lane.currentQty;
        const capacity = lane.capacity;

        pendingMappingWrites.set(mappingWriteKey(row), {
          order: rowNumber,
          row,
          productId,
          machine,
        });

        snapshots.push({
          import_batch_id: batchId,
          import_row_number: rowNumber,
          import_row_status: "imported",
          sync_run_id: context.syncRunId,
          source_provider: "xy",
          machine_id: machine.id,
          vms_machine_id: machine.vms_machine_id,
          slot_code: lane.slotCode,
          vms_product_id: identity.vmsProductId || null,
          third_party_product_id: identity.thirdPartyProductId || null,
          vms_product_name: identity.productName || null,
          product_id: productId,
          current_qty: currentQty,
          capacity,
          captured_at: context.capturedAt,
          locked_inventory_qty: integerValue(row.sdkcsl),
          vms_selling_price_lyd: identity.sellingPrice,
          product_image_url: identity.imageUrl || null,
          production_date: parseDate(row.scrq),
          aisle_status: text(row, "hdzt") || null,
          tray_status: text(row, "hdzt") || null,
          metadata: { provider: "xy", raw: row },
        });
        snapshotMachineIds.add(machine.id);

        if (productId) {
          const existingSlot = existingSlotByKey.get(`${machine.id}:${lane.slotCode}`);
          machineSlotUpserts.push({
            // Every row in a bulk PostgREST upsert must carry an id. If some rows
            // include it and others omit it, the omitted values are normalized to
            // null instead of using the database default.
            id: existingSlot?.id ?? randomUUID(),
            machine_id: machine.id,
            slot_code: lane.slotCode,
            product_id: productId,
            capacity,
            min_qty: Math.min(integerValue(existingSlot?.min_qty) ?? 2, capacity),
            par_qty: capacity,
            active: true,
          });
        }
      }

      stats.responseSummary[machine.vms_machine_id] = { rows: rows.length, message: response.message };
    } catch (error) {
      failedMachineIds.push(machine.vms_machine_id);
      stats.errors.push(`Machine ${machine.vms_machine_id}: ${safeErrorMessage(error)}`);
    }
  }

  const mappingWrites = Array.from(pendingMappingWrites.values()).sort((left, right) => left.order - right.order);
  for (const pending of mappingWrites) {
    try {
      await upsertXyProductMapping({
        supabase: context.supabase,
        resolver,
        row: pending.row,
        productId: pending.productId,
        machine: pending.machine,
        capturedAt: context.capturedAt,
        syncRunId: context.syncRunId,
      });
    } catch (error) {
      stats.errors.push(safeErrorMessage(error));
    }
  }

  const activation = assessXyLaneSnapshot({
    configuredMachineCount: machines.length,
    successfulMachineFetches,
    failedMachineIds,
    invalidLaneRows,
    previouslyDisplayedMachineIds: Array.from(previouslyDisplayedMachineIds),
    snapshotMachineIds: Array.from(snapshotMachineIds),
    snapshotCount: snapshots.length,
  });
  const { activationEligible, minimumMachineCoverage, missingPreviouslyDisplayedMachines } = activation;
  if (missingPreviouslyDisplayedMachines.length > 0) {
    stats.errors.push(
      `XY returned no configured lanes for ${missingPreviouslyDisplayedMachines.length} previously displayed machine(s); the previous verified snapshot remains active.`,
    );
  }
  if (!activationEligible && failedMachineIds.length === 0 && invalidLaneRows === 0 && missingPreviouslyDisplayedMachines.length === 0) {
    stats.errors.push("XY returned no complete lane snapshot; the previous verified snapshot remains active.");
  }

  if (snapshots.length) {
    await insertChunks(context.supabase, "vms_stock_snapshots", snapshots, 500);
    stats.rowsImported += snapshots.length;
  }
  if (activationEligible && machineSlotUpserts.length) {
    for (let index = 0; index < machineSlotUpserts.length; index += 200) {
      const chunk = machineSlotUpserts.slice(index, index + 200);
      const { error } = await context.supabase.from("machine_slots").upsert(chunk, { onConflict: "machine_id,slot_code" });
      if (error) throw new Error(`Could not synchronize XY machine lanes: ${error.message}`);
    }
    stats.rowsUpdated += machineSlotUpserts.length;
  }

  stats.responseSummary.laneValidation = {
    configured_rows: snapshots.length,
    planogram_rows_updated: activationEligible ? machineSlotUpserts.length : 0,
    placeholder_rows_skipped: placeholderRows,
    invalid_rows_skipped: invalidLaneRows,
    stale_verified_fallback_lanes: verifiedFallbackLaneRows,
    stale_verified_fallback_details: verifiedFallbackLanes,
    machine_fetches_expected: machines.length,
    machine_fetches_succeeded: successfulMachineFetches,
    machine_fetches_failed: failedMachineIds,
    previously_displayed_machines: previouslyDisplayedMachineIds.size,
    snapshot_machines: snapshotMachineIds.size,
    minimum_machine_coverage: minimumMachineCoverage,
    missing_previously_displayed_machines: missingPreviouslyDisplayedMachines,
    activation_blockers: activation.blockers,
    activation_eligible: activationEligible,
    mapping_rows_seen: snapshots.length,
    mapping_writes_attempted: mappingWrites.length,
    mapping_writes_deduplicated: Math.max(0, snapshots.length - mappingWrites.length),
  };

  await finishStockImportBatch(context, batchId, stats, activationEligible);
  return stats;
}

async function syncMachineStatusWork(context: SyncContext) {
  const stats = emptyStats();
  const machines = await loadXyMachines(context.supabase);
  const machinesByVmsId = new Map(machines.map((machine) => [machine.vms_machine_id, machine]));
  const snapshots: JsonRecord[] = [];

  // XY's queryMachineState currently returns "success" with an empty list
  // for every owned machine. The merchant-scoped queryMachine endpoint DOES
  // return live wlzt; use it as the authoritative online/offline signal,
  // never claim that unsupported temperature/humidity data is live.
  const response = await callXyApi("queryMachine", { shbh: context.config.merchantId });
  const rows = arrayify(response.data);
  stats.rowCount = rows.length;
  if (!rows.length) {
    stats.errors.push("XY returned an empty merchant machine list; no status was overwritten.");
    return stats;
  }

  const seen = new Set<string>();
  for (const row of rows) {
    const vmsMachineId = text(row, "jqbh");
    const machine = machinesByVmsId.get(vmsMachineId);
    if (!machine) continue;
    seen.add(vmsMachineId);
    const networkStatus = text(row, "wlzt");
    if (!networkStatus) {
      stats.rowsSkipped += 1;
      stats.errors.push(`Machine ${vmsMachineId}: XY did not return an online/offline status.`);
      continue;
    }

    snapshots.push({
      sync_run_id: context.syncRunId,
      machine_id: machine.id,
      vms_machine_id: vmsMachineId,
      network_status: networkStatus,
      temperature_raw: null,
      humidity_raw: null,
      raw_data: row,
      captured_at: context.capturedAt,
    });
    const { error } = await context.supabase.from("machines").update({
      vms_online_status: networkStatus,
      vms_temperature_raw: null,
      vms_humidity_raw: null,
      vms_temperature_c: null,
      last_vms_status_at: context.capturedAt,
      vms_last_synced_at: context.capturedAt,
      updated_at: new Date().toISOString(),
    }).eq("id", machine.id);
    if (error) {
      stats.errors.push(`Machine ${vmsMachineId} status update failed: ${error.message}`);
    } else {
      stats.rowsUpdated += 1;
    }
    stats.responseSummary[vmsMachineId] = { network_status: networkStatus, source: "queryMachine" };
  }

  for (const machine of machines) {
    if (seen.has(machine.vms_machine_id)) continue;
    stats.rowsSkipped += 1;
    stats.errors.push(
      `Machine ${machine.vms_machine_id} is linked in Snacky but missing from the current XY merchant; verify ownership or unlink it.`,
    );
  }

  if (snapshots.length) {
    await insertChunks(context.supabase, "vms_machine_status_snapshots", snapshots);
    stats.rowsImported += snapshots.length;
  }
  return stats;
}

async function testOfficialEndpoint(context: SyncContext, endpoint: XyVmsEndpoint, params: XyVmsParams) {
  const requestDebug = buildXyRequestDebug(endpoint, params, context.config);
  try {
    const result = await callXyApiRaw(endpoint, params);
    return { result, summary: summarizeRawResponse(endpoint, result) };
  } catch (error) {
    return { result: null, summary: failedEndpointSummary(endpoint, error, requestDebug) };
  }
}

async function testOfficialApiWork(context: SyncContext) {
  const stats = emptyStats();
  const machineTest = await testOfficialEndpoint(context, "queryMachine", { shbh: context.config.merchantId });

  stats.responseSummary.queryMachine = machineTest.summary;
  stats.rowCount += summaryRowCount(machineTest.summary);

  if (!summaryHttpOk(machineTest.summary) || summaryCode(machineTest.summary) !== "1") {
    const authMessage = officialAuthFailureMessage(machineTest.summary);
    if (authMessage) stats.errors.push(authMessage);
    stats.errors.push(`queryMachine failed: ${summaryMessage(machineTest.summary) || "No response message."}`);
  }

  return stats;
}

async function testUnsignedEndpoint(context: SyncContext, endpoint: XyVmsEndpoint, params: XyVmsParams) {
  try {
    const result = await callXyApiRaw(endpoint, params, { signingMode: "unsigned" });
    return { result, summary: summarizeRawResponse(endpoint, result) };
  } catch (error) {
    return { result: null, summary: failedEndpointSummary(endpoint, error) };
  }
}

async function testUnsignedMerchantWork(context: SyncContext) {
  const stats = emptyStats();
  const businessParams = { shbh: context.config.merchantId };
  const machineTest = await testUnsignedEndpoint(context, "queryMachine", businessParams);

  stats.responseSummary.queryMachine = machineTest.summary;
  stats.rowCount += summaryRowCount(machineTest.summary);

  if (summaryCode(machineTest.summary) !== "1") {
    stats.errors.push(
      looksLikeAuthSignFailure(machineTest.summary)
        ? "XY requires API key/secret/sign. Please request credentials from XY."
        : `queryMachine failed: ${summaryMessage(machineTest.summary) || "No response message."}`,
    );
    return stats;
  }

  const productTest = await testUnsignedEndpoint(context, "queryGoodDetails", businessParams);
  stats.responseSummary.queryGoodDetails = productTest.summary;
  stats.rowCount += summaryRowCount(productTest.summary);
  if (summaryCode(productTest.summary) !== "1") {
    stats.errors.push(
      looksLikeAuthSignFailure(productTest.summary)
        ? "XY requires API key/secret/sign. Please request credentials from XY."
        : `queryGoodDetails failed: ${summaryMessage(productTest.summary) || "No response message."}`,
    );
  }

  const machineRows = machineTest.result ? arrayify(machineTest.result.response.data) : [];
  const firstMachineId = machineRows.map((row) => text(row, "jqbh")).find(Boolean);
  if (!firstMachineId) {
    stats.errors.push("queryMachine returned code 1 but no jqbh machine rows.");
    return stats;
  }

  const machineParams = { shbh: context.config.merchantId, jqbh: firstMachineId };
  const goodsTest = await testUnsignedEndpoint(context, "queryMachineHdGoodPlus", machineParams);
  stats.responseSummary.queryMachineHdGoodPlus = goodsTest.summary;
  stats.rowCount += summaryRowCount(goodsTest.summary);
  if (summaryCode(goodsTest.summary) !== "1") {
    stats.errors.push(
      looksLikeAuthSignFailure(goodsTest.summary)
        ? "XY requires API key/secret/sign. Please request credentials from XY."
        : `queryMachineHdGoodPlus failed: ${summaryMessage(goodsTest.summary) || "No response message."}`,
    );
  }

  const stateTest = await testUnsignedEndpoint(context, "queryMachineState", machineParams);
  stats.responseSummary.queryMachineState = stateTest.summary;
  stats.rowCount += summaryRowCount(stateTest.summary);
  if (summaryCode(stateTest.summary) !== "1") {
    stats.errors.push(
      looksLikeAuthSignFailure(stateTest.summary)
        ? "XY requires API key/secret/sign. Please request credentials from XY."
        : `queryMachineState failed: ${summaryMessage(stateTest.summary) || "No response message."}`,
    );
  }

  return stats;
}

export async function syncXyMachines(options: SyncOptions = {}) {
  return runXySync("machines", options, syncMachinesWork);
}

export async function syncXyProducts(options: SyncOptions = {}) {
  return runXySync("products", options, syncProductsWork);
}

export async function syncXyMachineGoods(options: SyncOptions = {}) {
  return runXySync("machine_goods", options, syncMachineGoodsWork);
}

export async function syncXyMachineStatus(options: SyncOptions = {}) {
  return runXySync("machine_status", options, syncMachineStatusWork);
}

export async function testXyOfficialApi(options: SyncOptions = {}) {
  return runXySync("test_official", options, testOfficialApiWork);
}

export async function testXyUnsignedMerchant(options: SyncOptions = {}) {
  return runXySync("test_unsigned", options, testUnsignedMerchantWork);
}

export async function syncXyAll(options: SyncOptions = {}) {
  return runXySync("all", options, async (context) => {
    const aggregate = emptyStats();
    const steps: [string, (context: SyncContext) => Promise<SyncStats>][] = [
      ["machines", syncMachinesWork],
      ["products", syncProductsWork],
      ["machine_goods", syncMachineGoodsWork],
    ];

    for (const [name, step] of steps) {
      try {
        const stats = await step(context);
        mergeStats(aggregate, stats);
        aggregate.responseSummary[name] = stats.responseSummary;
      } catch (error) {
        aggregate.errors.push(`${name}: ${safeErrorMessage(error)}`);
      }
    }

    return aggregate;
  });
}

function completedRecently(completedAt: unknown, maxAgeMs: number, now = Date.now()) {
  const timestamp = Date.parse(String(completedAt ?? ""));
  return Number.isFinite(timestamp) && now - timestamp <= maxAgeMs;
}

async function latestDisplayedXyStockSnapshot(supabase: SupabaseServer) {
  const { data: snapshot, error: snapshotError } = await supabase
    .from("latest_vms_stock_by_slot")
    .select("import_batch_id, captured_at, source_provider")
    .eq("source_provider", "xy")
    .order("captured_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (snapshotError) throw new Error(`Could not check the XY stock displayed by the dashboard: ${snapshotError.message}`);
  return snapshot;
}

export async function ensureFreshXyRoutePlanningData({
  profile = null,
  stockMaxAgeMs = 10 * 60 * 1000,
  productMaxAgeMs = 10 * 60 * 1000,
  machineMaxAgeMs = 6 * 60 * 60 * 1000,
}: RoutePlanningRefreshOptions = {}): Promise<{
  outcome: RoutePlanningRefreshOutcome;
  refreshed: boolean;
  skipped: string | null;
  results: Array<{ type: string; status: string }>;
}> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return { outcome: "unavailable", refreshed: false, skipped: "Supabase is not configured.", results: [] };
  }

  const [{ data: recentRuns, error }, activeStockSnapshot] = await Promise.all([
    supabase
      .from("vms_sync_runs")
      .select("sync_type, status, started_at, completed_at, rows_imported, rows_updated")
      .eq("provider", "xy")
      .in("sync_type", ["machines", "products", "machine_goods", "all"])
      .order("started_at", { ascending: false })
      .limit(30),
    latestDisplayedXyStockSnapshot(supabase),
  ]);
  if (error) throw new Error(`Could not check XY sync freshness: ${error.message}`);

  const rows = recentRuns ?? [];
  const activeStockSync = rows.find((row) => (
    ["machines", "products", "machine_goods", "machine_status", "all"].includes(String(row.sync_type))
    && String(row.status) === "running"
    && completedRecently(row.started_at, 5 * 60 * 1000)
  ));
  if (activeStockSync) {
    return { outcome: "in_progress", refreshed: false, skipped: "XY stock refresh is already running.", results: [] };
  }

  const latestCompleted = (syncTypes: string[]) => rows.find((row) => (
    syncTypes.includes(String(row.sync_type))
    && ["completed", "completed_with_warnings"].includes(String(row.status))
    && Number(row.rows_imported ?? 0) + Number(row.rows_updated ?? 0) > 0
  ));
  const stockAlreadyFresh = Boolean(activeStockSnapshot && completedRecently(activeStockSnapshot.captured_at, stockMaxAgeMs));
  const results: Array<{ type: string; status: string }> = [];
  try {
    const latestMachines = latestCompleted(["machines", "all"]);
    if (!latestMachines || !completedRecently(latestMachines.completed_at, machineMaxAgeMs)) {
      const result = await syncXyMachines({ profile });
      results.push({ type: "machines", status: result.status });
    }

    const latestProducts = latestCompleted(["products", "all"]);
    // A one-minute tolerance prevents scheduler jitter from skipping the next
    // ten-minute catalog poll. Manual refreshes still reuse recent data.
    if (!latestProducts || !completedRecently(latestProducts.started_at ?? latestProducts.completed_at, Math.max(60_000, productMaxAgeMs - 60_000))) {
      const result = await syncXyProducts({ profile });
      results.push({ type: "products", status: result.status });
    }
    if (stockAlreadyFresh) {
      return { outcome: "already_fresh", refreshed: results.length > 0, skipped: "XY lane stock is already fresh.", results };
    }

    const stockResult = await syncXyMachineGoods({ profile });
    results.push({ type: "machine_goods", status: stockResult.status });
    const refreshedSnapshot = await latestDisplayedXyStockSnapshot(supabase);
    const refreshed = stockResult.status !== "failed"
      && Boolean(refreshedSnapshot)
      && completedRecently(refreshedSnapshot?.captured_at, stockMaxAgeMs);
    return {
      outcome: refreshed ? "refreshed" : stockResult.status === "failed" ? "failed" : "unavailable",
      refreshed,
      skipped: refreshed ? null : "XY did not return an importable lane snapshot.",
      results,
    };
  } catch (error) {
    if (error instanceof XySyncAlreadyRunningError) {
      return { outcome: "in_progress", refreshed: false, skipped: error.message, results };
    }
    throw error;
  }
}
