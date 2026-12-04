import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const syncSource = fs.readFileSync(new URL("../src/lib/xy-vms-sync.ts", import.meta.url), "utf8");
const routeSource = fs.readFileSync(new URL("../src/app/routes/new/RouteCreateForm.tsx", import.meta.url), "utf8");
const cronSource = fs.readFileSync(new URL("../src/app/api/cron/xy-vms/route.ts", import.meta.url), "utf8");
const backgroundSyncSource = fs.readFileSync(new URL("../src/components/XyBackgroundSync.tsx", import.meta.url), "utf8");
const shellSource = fs.readFileSync(new URL("../src/components/ShellChrome.tsx", import.meta.url), "utf8");
const dashboardSource = fs.readFileSync(new URL("../src/app/dashboard/page.tsx", import.meta.url), "utf8");
const refillsSource = fs.readFileSync(new URL("../src/app/refills/page.tsx", import.meta.url), "utf8");
const refillAutomationSource = fs.readFileSync(new URL("../src/lib/refill-route-automation.ts", import.meta.url), "utf8");
const operatorPickListSource = fs.readFileSync(new URL("../src/app/operator/routes/[id]/pick-list/page.tsx", import.meta.url), "utf8");
const operatorStopSource = fs.readFileSync(new URL("../src/app/operator/routes/[id]/stops/[stopId]/page.tsx", import.meta.url), "utf8");
const xyControlSource = fs.readFileSync(new URL("../src/lib/xy-vms-control.ts", import.meta.url), "utf8");
const xySlotProductRouteSource = fs.readFileSync(new URL("../src/app/api/operator/routes/[id]/stops/[stopId]/xy-slot-product/route.ts", import.meta.url), "utf8");
const xySlotSwapRouteSource = fs.readFileSync(new URL("../src/app/api/operator/routes/[id]/stops/[stopId]/xy-slot-swap/route.ts", import.meta.url), "utf8");
const schedulerMigration = fs.readFileSync(new URL("../supabase/migrations/20260902150000_xy_vms_durable_scheduler.sql", import.meta.url), "utf8");
const vercelConfig = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));

test("official XY catalog creates unique products and preserves purchase costs without inventing stock", () => {
  const migration = fs.readFileSync(new URL("../supabase/migrations/20261204005224_xy_catalog_atomic_product_import.sql", import.meta.url), "utf8");
  assert.match(syncSource, /rpc\("snacky_import_xy_catalog_v1"/);
  assert.match(syncSource, /callXyApi\("queryGoodDetails"/);
  assert.match(syncSource, /result\.vms_product_id !== entry\.vms_product_id/);
  assert.match(syncSource, /result\.image_needs_cache/);
  assert.match(migration, /lock table public\.products,public\.vms_product_mappings in share row exclusive mode/);
  assert.match(migration, /insert into public\.products/);
  assert.match(migration, /v_reason:='duplicate_vendor_id'/);
  assert.match(migration, /v_reason:='possible_existing_product'/);
  assert.match(migration, /v_reason:='already_linked_to_another_xy_id'/);
  assert.match(migration, /v_id ~ '\^0\+\$'/);
  assert.match(migration, /v_map\.match_status='ignored'/);
  assert.match(migration, /p\.last_purchase_line_id is null and p\.cost_price_source not in \('manual','latest_purchase'\)/);
  assert.match(migration, /else v_status:='archived'/);
  assert.match(migration, /grant execute on function public\.snacky_import_xy_catalog_v1\(jsonb,uuid,timestamptz\) to service_role/);
  assert.doesNotMatch(migration, /insert into public\.inventory_movements|update public\.inventory_movements/);
  assert.match(syncSource, /productMaxAgeMs = 10 \* 60 \* 1000/);
  assert.ok(syncSource.indexOf("const latestProducts = latestCompleted") < syncSource.indexOf("if (stockAlreadyFresh)"));
  const laneResolver = syncSource.slice(syncSource.indexOf("function findProduct("),syncSource.indexOf("async function loadProductResolver("));
  assert.match(laneResolver, /mapping\?\.product_id && mapping\.match_status === "confirmed"/);
  assert.doesNotMatch(laneResolver, /productsByName\.get/);
});

test("configured XY lanes update the planogram and placeholders are skipped", () => {
  assert.match(syncSource, /lane\.kind === "placeholder"/);
  assert.match(syncSource, /from\("machine_slots"\)\.upsert\(chunk, \{ onConflict: "machine_id,slot_code" \}\)/);
  assert.match(syncSource, /slot_code: lane\.slotCode/);
  assert.match(syncSource, /par_qty: capacity/);
  assert.match(syncSource, /id: existingSlot\?\.id \?\? randomUUID\(\)/);
  assert.doesNotMatch(syncSource, /\.\.\.\(existingSlot\?\.id \? \{ id: existingSlot\.id \} : \{\}\)/);
  assert.ok(
    syncSource.indexOf("const activation = assessXyLaneSnapshot") < syncSource.indexOf("if (activationEligible && machineSlotUpserts.length)"),
    "planogram writes must happen only after the complete-snapshot safety decision",
  );
});

test("route creation refreshes and allocates XY quantities automatically", () => {
  assert.match(routeSource, /refreshXyRoutePlanningDataAction\(\)/);
  assert.match(routeSource, /result\.outcome === "in_progress"/);
  assert.match(routeSource, /applySuggestedQuantities\(\[machineId\], nextMachineIds\)/);
  assert.match(routeSource, /Current \$\{lane\.currentQty\} \/ Capacity \$\{lane\.capacity\} \/ Bring \$\{lane\.neededQty\}/);
  assert.match(routeSource, /Storage shortage — choose what to do/);
  assert.match(routeSource, /Make original 0/);
  assert.match(routeSource, /Swap from storage/);
});

test("unattended XY sync evaluates refill needs without creating or assigning routes", () => {
  assert.match(cronSource, /process\.env\.CRON_SECRET/);
  assert.match(cronSource, /authorization/);
  assert.match(cronSource, /SUPABASE_SCHEDULER_TOKEN_SHA256/);
  assert.match(cronSource, /ensureFreshXyRoutePlanningData\(\)/);
  assert.match(cronSource, /runRefillRouteAutomation\(\)/);
  assert.match(refillAutomationSource, /mode: "review_only"/);
  assert.match(refillAutomationSource, /awaitingAdminAssignment: pending\.length > 0/);
  assert.match(refillAutomationSource, /Never create, assign, or append route stops from the unattended scheduler/);
  assert.doesNotMatch(refillAutomationSource, /\.from\("routes"\)[\s\S]{0,400}\.insert\(/);
  assert.doesNotMatch(refillAutomationSource, /\.from\("route_stops"\)[\s\S]{0,400}\.insert\(/);
  assert.match(cronSource, /export const POST = refreshXy/);
  assert.doesNotMatch(cronSource, /syncXyAll\(\)/);
  // The application now runs on Railway. Keep Vercel disabled to avoid
  // duplicate XY machine jobs and billing; Supabase pg_cron remains the
  // authenticated scheduler pointed at Railway through its Vault URL.
  assert.equal("crons" in vercelConfig, false);
  assert.deepEqual(vercelConfig.git.deploymentEnabled, {"*": false});
  const railwayCutover = fs.readFileSync(new URL("./sql/railway-staging-supabase-vault-url-cutover.sql", import.meta.url), "utf8");
  assert.match(railwayCutover, /xy_vms_scheduler_url/);
  assert.match(railwayCutover, /snacky-os-staging-staging[.]up[.]railway[.]app\/api\/cron\/xy-vms/);
  assert.match(schedulerMigration, /vault\.decrypted_secrets/);
  assert.match(schedulerMigration, /snacky-xy-vms-hourly/);
  assert.match(schedulerMigration, /'7 \* \* \* \*'/);
  assert.match(schedulerMigration, /timeout_milliseconds => 180000/);
  assert.match(schedulerMigration, /idx_vms_sync_runs_one_running_xy_import/);
});

test("operator pickup uses the admin-reviewed plan without silently recalculating", () => {
  assert.doesNotMatch(operatorPickListSource, /prepareRouteForPickup/);
  assert.doesNotMatch(operatorPickListSource, /Pickup quantities updated from the latest XY stock/);
  assert.match(operatorPickListSource, /Route started\./);
});

test("machine stop XY Change and Move use focused modal UX without page jumping", () => {
  assert.match(operatorStopSource, /min-h-11 touch-manipulation select-none/);
  assert.match(operatorStopSource, /fixed inset-0 z-50 flex items-end justify-center/);
  assert.match(operatorStopSource, /role="dialog"/);
  assert.match(operatorStopSource, /aria-modal="true"/);
  assert.match(operatorStopSource, /document\.body\.style\.overflow = "hidden"/);
  assert.match(operatorStopSource, /overscroll-contain/);
  assert.match(operatorStopSource, /tr\("Cancel", "إلغاء"\)/);
  assert.doesNotMatch(operatorStopSource, /xyLayoutEditorRef[\\s\\S]*scrollIntoView/);
  assert.match(operatorStopSource, /xyEditSlotCode === slot\.slotCode/);
  assert.match(operatorStopSource, /xySwapSourceSlotCode === slot\.slotCode/);
});

test("XY slot writes use the vendor-verified signed fields and fail closed on rejection", () => {
  assert.match(xyControlSource, /buildXySlotProductWriteParams/);
  assert.match(xyControlSource, /merchantId: config\.merchantId/);
  assert.match(xyControlSource, /vmsMachineId: args\.vmsMachineId/);
  assert.match(xyControlSource, /slotCode: args\.slotCode/);
  assert.match(xyControlSource, /vmsProductId: args\.vmsProductId/);
  assert.match(xyControlSource, /priceLyd: args\.priceLyd/);
  assert.match(xyControlSource, /stockQty: args\.stockQty/);
  assert.match(xyControlSource, /XY_SLOT_PRODUCT_WRITE_ENDPOINT/);
  assert.match(xyControlSource, /accepted: response\.ok && String\(code \?\? ""\) === "1"/);
  assert.match(xySlotProductRouteSource, /if \(!write\.accepted\)/);
  assert.match(xySlotProductRouteSource, /xy_slot_product_change_rejected/);
  assert.match(xySlotProductRouteSource, /XY_WRITE_REJECTED/);
  assert.match(xySlotSwapRouteSource, /if \(!firstWrite\.accepted\)/);
  assert.match(xySlotSwapRouteSource, /secondWrite\.accepted/);
  assert.match(xySlotSwapRouteSource, /XY rejected rollback/);
});

test("authorized planners refresh XY in the background without pressing sync", () => {
  assert.match(backgroundSyncSource, /refreshXyRoutePlanningDataAction\(\)/);
  assert.match(backgroundSyncSource, /30 \* 60 \* 1000/);
  assert.match(backgroundSyncSource, /visibilitychange/);
  assert.match(shellSource, /hasPermission\(profile, "routes\.create"\)/);
  assert.match(shellSource, /<XyBackgroundSync enabled=\{canRefreshXy\}/);
  assert.match(backgroundSyncSource, /routerRef\.current\.refresh\(\)/);
  assert.match(backgroundSyncSource, /result\.outcome === "in_progress"/);
  assert.match(syncSource, /latestDisplayedXyStockSnapshot\(supabase\)/);
  assert.doesNotMatch(syncSource, /const latestStock = latestCompleted\(\["machine_goods", "all"\]\)/);
  assert.match(syncSource, /activationEligible/);
  assert.match(syncSource, /"partially_imported"/);
  assert.match(dashboardSource, /\.eq\("source_provider", "xy"\)/);
  assert.match(refillsSource, /\.eq\("source_provider", "xy"\)/);
  assert.match(dashboardSource, /vms_import_batches!inner/);
  assert.match(refillsSource, /vms_import_batches!inner/);
});
