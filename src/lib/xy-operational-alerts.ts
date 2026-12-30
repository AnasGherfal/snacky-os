import "server-only";
import {scanOperations} from "./operations-scan";
import { serviceTargets, tripoliClock, scheduleStatus, stockReview, serviceAlertKinds } from "@/lib/service-outcomes";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { getXyLiveSalesConfig } from "@/lib/xy-live-sales-sync";
import { getXyStockActivityNotices } from "@/lib/xy-stock-activity-alerts";
import { CASH_ELIGIBLE_VMS_BATCH_STATUSES } from "@/lib/vms-cash-source";
import { knownXyNotificationEventKeys, lastSaleTimestamp, noSalesFor24Hours, verifiedRecentXySalesEvidence, verifiedSalesCoverage, xyOperationalAlertEventKey } from "@/lib/xy-operational-alert-rules";

type Db = NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
type Notice = {
  kind: string;
  scope: string;
  episode: string;
  type: string;
  title: string;
  message: string;
  titleAr: string;
  messageAr: string;
  url: string;
  sourceId?: string;
  recipientId?: string;
};
type Machine = {
  id: string; name: string; machine_code: string | null; status: string;
  vms_machine_id: string | null; vms_online_status: string | null;
  last_vms_status_at: string | null; created_at: string;
};

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

function dateMs(value: unknown): number | null {
  const valueMs = Date.parse(String(value ?? ""));
  return Number.isFinite(valueMs) ? valueMs : null;
}

function reportError(error: { message?: string } | null, task: string) {
  if (error) throw new Error(`XY alert scan ${task} failed: ${error.message ?? "unknown database error"}`);
}

function simpleNotice(kind: string, scope: string, episode: string, title: string, message: string, titleAr: string, messageAr: string, url = "/admin/vms-api", sourceId?: string): Notice {
  return { kind, scope, episode, type: kind, title, message, titleAr, messageAr, url, sourceId };
}

/**
 * Read-only operational scan; creates records in Snacky OS's existing in-app
 * notification bell, NOT phone push, email, or ChatGPT reminders.
 * It is safe to retry every ten minutes: the existing unique event_key
 * constraint makes delivery idempotent across concurrently running workers.
 */
export async function scanXyOperationalAlerts(options: { now?: Date } = {}) {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error("XY operational notifications unavailable: no service database");
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const thirtyMinutesAgo = new Date(nowMs - 30 * MINUTE).toISOString();
  const notices: Notice[] = [];
  const desk = process.env.SNACKY_OPS_DESK === "1";
  // Independent opt-in after confirming staff working hours. A reminder
  // failure cannot interrupt XY recovery or existing operational alerts.
  const hour = (now.getUTCHours() + 2) % 24;
  if (process.env.SNACKY_CLOSE_REMINDERS === "1" && hour >= 17 && hour < 20) {
    try {
      const reminders = await db.rpc("snacky_close_reminders_v1");
      if (reminders.error) console.warn("[close] Reminder read unavailable", reminders.error.code);
    } catch {
      console.warn("[close] Reminder request failed");
    }
  }

  const [
    ownersResult, machinesResult, activeStockResult, stockRunResult,
    activeBatchResult, salesRunResult, lastSalesSuccessResult,
    productQueueResult, selectionQueueResult,
  ] = await Promise.all([
    db.from("profiles").select("id,role,roles,team_member_id,must_change_password").eq("active_status", "active"),
    db.from("machines").select("id,name,machine_code,status,vms_machine_id,vms_online_status,last_vms_status_at,created_at").not("vms_machine_id", "is", null).eq("status", "active"),
    db.from("latest_vms_stock_by_slot").select("machine_id").eq("source_provider", "xy").limit(2000),
    db.from("vms_sync_runs").select("id,status,completed_at,response_summary,created_at").eq("provider", "xy").eq("sync_type", "machine_goods").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("vms_import_batches").select("id,imported_at").eq("source_type", "api").eq("report_type", "stock").eq("is_active", true).order("imported_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("vms_sync_runs").select("id,status,completed_at,response_summary").eq("provider", "xy_web").eq("sync_type", "sales_live").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("vms_sync_runs").select("id").eq("provider", "xy_web").eq("sync_type", "sales_live").in("status", ["completed", "completed_with_warnings"]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("xy_pending_slot_changes").select("id,machine_id,slot_code,status,last_error,created_at").in("status", ["pending", "conflict"]).order("created_at", { ascending: false }).limit(200),
    db.from("xy_stop_quantity_syncs").select("id,machine_id,slot_code,status,last_error,created_at").in("status", ["pending", "conflict"]).order("created_at", { ascending: false }).limit(200),
  ]);
  for (const [label,result] of [
    ["owners",ownersResult], ["machines",machinesResult],["active machine stock",activeStockResult],
    ["stock sync",stockRunResult],["active stock batch",activeBatchResult],
    ["sales sync",salesRunResult],["last successful sales sync",lastSalesSuccessResult],
    ["product queue",productQueueResult],["selection queue",selectionQueueResult],
  ] as Array<[string,{error:{message:string}|null}]>) reportError(result.error, label);

  const owners = (ownersResult.data ?? []).filter((profile) =>
    profile.role === "owner" || (Array.isArray(profile.roles) && profile.roles.includes("owner")));
  if (!owners.length) return { checked: true, ownerCount: 0, created: 0, existing: 0, alerts: 0 };

  const machines = (machinesResult.data ?? []) as Machine[];
  const nameById = new Map(machines.map((machine) => [machine.id, machine.name]));
  const stockedMachineIds = new Set((activeStockResult.data ?? []).map((row) => String(row.machine_id ?? "")).filter(Boolean));
  const active = activeBatchResult.data;
  const activeMs = dateMs(active?.imported_at);

  // These mean the import pipeline is unavailable, not that there were no sales.
  if (activeMs === null || nowMs - activeMs > 30 * MINUTE) {
    notices.push(simpleNotice(
      "xy_stock_stale", "global", String(active?.id ?? "none"),
      "XY inventory updates are delayed",
      "No verified XY inventory batch became active during the last 30 minutes. Route quantities may be outdated.",
      "تأخر تحديث مخزون XY",
      "لم يتم تفعيل بيانات مخزون مؤكدة من XY خلال آخر 30 دقيقة. قد تكون كميات جولات التعبئة قديمة.",
    ));
  }

  const stockSummary = (stockRunResult.data?.response_summary ?? {}) as Record<string, unknown>;
  const validation = (stockSummary.laneValidation ?? {}) as Record<string, unknown>;
  const fallback = Array.isArray(validation.stale_verified_fallback_details) ? validation.stale_verified_fallback_details : [];
  for (const item of fallback.slice(0, 20)) {
    if (!item || typeof item !== "object") continue;
    const row = item as { machine?: unknown; slot?: unknown; verified_at?: unknown };
    const vmsId = String(row.machine ?? "").trim();
    const slotCode = String(row.slot ?? "").trim();
    const lastVerifiedAt = String(row.verified_at ?? "").trim();
    if (!vmsId || !slotCode || !lastVerifiedAt) continue;
    const machine = machines.find((entry) => entry.vms_machine_id === vmsId);
    const machineName = machine?.name ?? vmsId;
    notices.push(simpleNotice(
      "xy_lane_stale", `${vmsId}:${slotCode}`, lastVerifiedAt,
      `XY inventory needs review: ${machineName}`,
      `Selection ${slotCode} has an impossible XY quantity. Snacky uses its last verified value, not a live reading. Correct the stock or capacity in XY.`,
      `مخزون XY يحتاج مراجعة: ${machineName}`,
      `الخانة ${slotCode} ترجع كمية غير صحيحة من XY. يعرض سناكي آخر كمية مؤكدة وليس قراءة مباشرة. يرجى تصحيح الكمية أو السعة.`,
      "/admin/vms-api", machine?.id,
    ));
  }

  for (const machine of machines) {
    // No-stock registered/standby machines are not necessarily operating.
    if (!stockedMachineIds.has(machine.id)) continue;
    const statusAt = dateMs(machine.last_vms_status_at);
    if (statusAt === null || nowMs - statusAt > 30 * MINUTE) {
      notices.push(simpleNotice(
        "xy_machine_status_stale", machine.id, String(machine.last_vms_status_at ?? "never"),
        `XY status is outdated: ${machine.name}`,
        "No verified machine connection status in the last 30 minutes. Check XY before treating the machine as online.",
        `حالة الماكينة غير محدثة: ${machine.name}`,
        "لم تصل حالة اتصال مؤكدة من XY خلال آخر 30 دقيقة. يرجى التأكد من حالة الماكينة.",
        "/machines/status",machine.id,
      ));
      continue;
    }
    if (!desk && machine.vms_online_status === "0") {
      const lastOnline = await db.from("vms_machine_status_snapshots")
        .select("captured_at").eq("machine_id", machine.id).eq("network_status", "1")
        .order("captured_at", { ascending: false }).limit(1).maybeSingle();
      reportError(lastOnline.error, "last online status");
      notices.push(simpleNotice(
        "xy_machine_offline", machine.id, String(lastOnline.data?.captured_at ?? "never-online"),
        `Machine reported offline: ${machine.name}`,
        "XY currently reports this stocked machine as offline. Check power and network connection.",
        `الماكينة غير متصلة: ${machine.name}`,
        "تفيد XY بأن هذه الماكينة غير متصلة حالياً. يرجى فحص الكهرباء والإنترنت.",
        "/machines/status",machine.id,
      ));
    }
  }

  for (const [kind,rows] of [
    ["Product/price",productQueueResult.data ?? []],
    ["Selection stock/price",selectionQueueResult.data ?? []],
  ] as const) {
    for (const row of rows) {
      if (desk && !nameById.has(String(row.machine_id))) continue;
      if (row.status === "pending" && String(row.created_at ?? "") > thirtyMinutesAgo) continue;
      const name = nameById.get(String(row.machine_id)) ?? "Unknown machine";
      notices.push(simpleNotice(
        row.status === "conflict" ? "xy_write_conflict" : "xy_write_delayed",
        String(row.id), row.status === "conflict" ? "conflict" : "delayed-30m",
        `XY change requires attention: ${name}`,
        `${kind} update at selection ${row.slot_code ?? "?"} is ${row.status === "conflict" ? "in conflict" : "still unverified after 30 minutes"}.${row.last_error ? " " + String(row.last_error).slice(0, 170) : ""}`,
        `تعديل XY يحتاج متابعة: ${name}`,
        `تعديل ${kind === "Product/price" ? "المنتج أو السعر" : "المخزون أو السعر"} للخانة ${row.slot_code ?? "؟"} ${row.status === "conflict" ? "فشل أو تعارض" : "لم يتم تأكيده منذ 30 دقيقة"}.`,
      ));
    }
  }

  const salesConfig = getXyLiveSalesConfig();
  const latestSales = salesRunResult.data;
  const summary = (latestSales?.response_summary ?? {}) as Record<string, unknown>;
  let salesReady = salesConfig.ready && verifiedSalesCoverage({
    status: latestSales?.status ?? null,
    completed_at: latestSales?.completed_at ?? null,
    range_start: typeof summary.range_start === "string" ? summary.range_start : null,
    range_end: typeof summary.range_end === "string" ? summary.range_end : null,
    fetched_rows: Number(summary.fetched_rows ?? 0),
    mapped_machine_rows: Number(summary.mapped_machine_rows ?? 0),
    coverage_complete: summary.coverage_complete === true,
  }, nowMs);

  if (salesReady) {
    // A plausible sync summary alone cannot establish persisted XY source
    // coverage. Require at least one actual successful, product+machine-mapped
    // transaction from an eligible, non-deleted batch in the last 24 hours.
    // Otherwise an empty/archived feed could make every stocked machine appear
    // to have made zero sales. This check is read-only and never invents money.
    const since = new Date(nowMs - 24 * HOUR).toISOString();
    const nowIso = now.toISOString();
    const [recentPayment,recentDelivery] = await Promise.all([
      db.from("vms_transactions_raw")
        .select("payment_time,delivery_time,batch:vms_import_batches!inner(id)")
        .in("batch.status",[...CASH_ELIGIBLE_VMS_BATCH_STATUSES])
        .is("batch.deleted_at",null)
        .eq("transaction_status","successful_sale")
        .not("mapped_machine_id","is",null)
        .not("mapped_product_id","is",null)
        .gte("payment_time",since).lte("payment_time",nowIso)
        .order("payment_time",{ascending:false}).limit(1).maybeSingle(),
      db.from("vms_transactions_raw")
        .select("payment_time,delivery_time,batch:vms_import_batches!inner(id)")
        .in("batch.status",[...CASH_ELIGIBLE_VMS_BATCH_STATUSES])
        .is("batch.deleted_at",null)
        .eq("transaction_status","successful_sale")
        .not("mapped_machine_id","is",null)
        .not("mapped_product_id","is",null)
        .gte("delivery_time",since).lte("delivery_time",nowIso)
        .order("delivery_time",{ascending:false}).limit(1).maybeSingle(),
    ]);
    if (recentPayment.error || recentDelivery.error) {
      // This signal can fail independently. Keep machine-status and stock
      // alerts working instead of letting a sales query abort the entire scan.
      console.warn("[xy-alerts] Unable to verify recent eligible XY sale evidence", {
        paymentError:recentPayment.error?.message??null,
        deliveryError:recentDelivery.error?.message??null,
      });
      salesReady=false;
    } else {
      salesReady=verifiedRecentXySalesEvidence(
        [recentPayment.data,recentDelivery.data],nowMs,
      );
    }
  }

  if (!salesReady) {
    notices.push(simpleNotice(
      "xy_sales_feed_unavailable", "global", String(lastSalesSuccessResult.data?.id ?? "never-ready"),
      "Automatic XY sales monitoring is unavailable",
      "Sales data is disabled, delayed, incomplete or unverified. Snacky will NOT claim a machine made no sales until its XY transaction feed is verified.",
      "تعذر التحقق من مبيعات XY التلقائية",
      "بيانات المبيعات غير مفعلة أو متأخرة أو غير مكتملة. لن يعتبر سناكي أن الماكينة لم تبع إلا بعد التأكد من مصدر العمليات.",
    ));
  } else if (!desk) {
    // Only once a complete, recent XY transaction-window is verified can an
    // absence of sales be treated as a meaningful signal. Use the same
    // non-deleted imported-batch provenance as cash reconciliation and XY
    // sales health. Archived, failed and orphan raw rows are not evidence
    // of recent successful transactions or machine activity.
    let machineSalesReadIncomplete=false;
    for (const machine of machines) {
      if (!stockedMachineIds.has(machine.id)) continue;
      if (machine.vms_online_status !== "1") continue;
      const [payment,delivery] = await Promise.all([
        db.from("vms_transactions_raw")
          .select("payment_time,delivery_time,batch:vms_import_batches!inner(id)")
          .in("batch.status",[...CASH_ELIGIBLE_VMS_BATCH_STATUSES])
          .is("batch.deleted_at",null)
          .eq("mapped_machine_id",machine.id).eq("transaction_status","successful_sale")
          .not("payment_time","is",null)
          .order("payment_time",{ascending:false,nullsFirst:false}).limit(1).maybeSingle(),
        db.from("vms_transactions_raw")
          .select("payment_time,delivery_time,batch:vms_import_batches!inner(id)")
          .in("batch.status",[...CASH_ELIGIBLE_VMS_BATCH_STATUSES])
          .is("batch.deleted_at",null)
          .eq("mapped_machine_id",machine.id).eq("transaction_status","successful_sale")
          .not("delivery_time","is",null)
          .order("delivery_time",{ascending:false,nullsFirst:false}).limit(1).maybeSingle(),
      ]);
      if (payment.error || delivery.error) {
        machineSalesReadIncomplete=true;
        console.warn("[xy-alerts] Could not verify XY machine sales",{
          machineId:machine.id,
          paymentError:payment.error?.message??null,
          deliveryError:delivery.error?.message??null,
        });
        continue;
      }
      const latestAt = Math.max(
        lastSaleTimestamp(payment.data) ?? 0,
        lastSaleTimestamp(delivery.data) ?? 0,
      ) || null;
      if (!noSalesFor24Hours(latestAt, dateMs(machine.created_at) ?? Number.NaN, nowMs)) continue;
      const recentAtLabel = latestAt ? new Date(latestAt).toISOString() : "no-history";
      notices.push(simpleNotice(
        "xy_machine_no_sales_24h", machine.id, recentAtLabel,
        `No sales for 24 hours: ${machine.name}`,
        "XY's verified live transaction feed contains no successful sale for this machine in the past 24 hours. Inspect the machine and payment system.",
        `لا توجد مبيعات منذ 24 ساعة: ${machine.name}`,
        "لم تُسجّل بيانات XY المؤكدة أي عملية بيع ناجحة لهذه الماكينة خلال آخر 24 ساعة. يرجى فحص الماكينة ونظام الدفع.",
        "/sales", machine.id,
      ));
    }
    if (machineSalesReadIncomplete) {
      notices.push(simpleNotice(
        "xy_sales_machine_query_unavailable", "global",
        String(lastSalesSuccessResult.data?.id ?? "unknown"),
        "Some XY machine sales checks are unavailable",
        "One or more XY machine transaction reads failed. Snacky skipped their no-sales warnings rather than treating missing records as zero sales.",
        "تعذر التحقق من مبيعات بعض الماكينات",
        "فشل التحقق من معاملات بعض الماكينات. لم يصدر سناكي تنبيه عدم المبيعات لها لأن البيانات غير المؤكدة لا تعني صفر مبيعات.",
      ));
    }
  }

  // Machine-specific independent inventory-activity warnings. Hospitals use
  // shorter active-hour windows; campus weekends / closing hours are suppressed;
  // malls need strong same-weekday historical evidence.
  if(desk){
    try { await scanOperations(db,now,salesReady); }
    catch(error){
      console.error("[ops]",error);
      notices.push(simpleNotice("ops_unavailable","global",now.toISOString().slice(0,10),"Monitoring delayed","Check operations worker before relying on its results.","تأخر الرصد","تحقق من خدمة المتابعة.","/issues"));
    }
  } else {
  const activityAlerts=await getXyStockActivityNotices({
    db,machines,now,activeStockMachineIds:stockedMachineIds,
    activeStockImportedAt:active?.imported_at??null,
  });
  notices.push(...activityAlerts);
  }

  // Service targets are a pilot, not working hours or approved salary changes.
  // Reuse this existing worker and in-app notification ledger; no extra cron or build.
  try {
    const clock=tripoliClock(now);
    const start=new Date(clock.day+"T00:00:00+02:00");
    const end=new Date(start.getTime()+86400000);
    const [coverage,memberRows,visits,observations,openStops]=await Promise.all([
      db.from("smart_work_coverage_settings").select("machine_id,value").eq("kind","machine"),
      db.from("team_members").select("id,active,active_status,must_change_password,role,roles").eq("active",true).eq("active_status","active"),
      db.from("route_stops").select("machine_id,route_id,status,completed_at").gte("completed_at",start.toISOString()).lt("completed_at",end.toISOString()),
      db.rpc("snacky_smart_duty_observations"),
      db.from("route_stops").select("machine_id,route_id,status,routes!inner(operator_id,route_date,status)").in("routes.status",["assigned","in_progress","pickup_confirmed"]).lte("routes.route_date",clock.day).not("status","in","(completed,skipped,canceled)"),
    ]);
    for(const result of [coverage,memberRows,visits,observations,openStops])reportError(result.error,"service review");
    const eligible=new Set((memberRows.data??[]).filter(m=>!m.must_change_password&& (m.role==="operator"||m.role==="owner"||m.role==="admin"||m.role==="supervisor"||m.roles?.some((role:string)=>["operator","owner","admin","supervisor"].includes(role)))).map(m=>String(m.id)));
    const profiles=(ownersResult.data??[]).filter(p=>!p.must_change_password&&p.team_member_id&&eligible.has(String(p.team_member_id)));
    const open=(openStops.data??[]) as unknown as Array<{machine_id:string;routes:{operator_id:string|null}|Array<{operator_id:string|null}>}>;
    for(const machine of machines){
      const target=serviceTargets.find(t=>t.machineId===machine.id);
      const cfg=(coverage.data??[]).find(c=>c.machine_id===machine.id)?.value as {enabled?:boolean;primaryId?:string;backupId?:string}|undefined;
      const activePrimary=cfg?.enabled&&cfg.primaryId&&eligible.has(cfg.primaryId)?cfg.primaryId:null;
      const activeBackup=Boolean(cfg?.enabled&&cfg.backupId&&eligible.has(cfg.backupId)&&cfg.backupId!==activePrimary);
      const candidates=[...new Set(open.filter(s=>s.machine_id===machine.id).map(s=>Array.isArray(s.routes)?s.routes[0]?.operator_id:s.routes?.operator_id))];
      // Existing assigned work wins. Conflicting/unknown assignments require owner review,
      // not a reminder to an arbitrary employee or a new route.
      const responsible=candidates.length===1&&candidates[0]&&eligible.has(candidates[0])?candidates[0]:candidates.length===0?activePrimary:null;
      const operator=profiles.find(p=>String(p.team_member_id)===responsible&&(p.role==="operator"||p.roles?.includes("operator")));
      const schedule=target?scheduleStatus(target,now,(visits.data??[]).filter(v=>v.machine_id===machine.id)):null;
      const obs=(observations.data??[]) as Array<{machine_id:string;priority:string;oldest_at:string|null;unknown_lanes:number;unmapped_lanes:number}>;
      const stock=stockReview(obs.find(o=>o.machine_id===machine.id),now);
      for(const kind of serviceAlertKinds(schedule,stock,activeBackup)){
        const details:Record<string,[string,string,string,string]>={
          service_due_soon:["Service deadline approaching","No completed visit is recorded yet; review readiness before the planned deadline.","اقتراب موعد الخدمة","لم تسجل زيارة مكتملة بعد؛ راجع جاهزية الماكينة قبل الموعد المخطط."],
          service_deadline_review:["Service deadline passed","No completed visit is recorded before the target. Check actual service, access and circumstances; arrange coverage if needed.","تجاوز موعد الخدمة","لا توجد زيارة مكتملة مسجلة قبل الموعد. تحقق من الخدمة والظروف ورتب التغطية عند الحاجة."],
          service_stock_immediate:["Immediate stock attention","Verified stock readings indicate immediate attention; arrange service as soon as access allows.","المخزون يحتاج تدخلاً فورياً","تشير قراءة المخزون إلى ضرورة التدخل فوراً حسب إمكانية الوصول."],
          service_stock_urgent:["Urgent stock review","Review depleted slots and arrange timely service even outside the planned visit schedule.","مراجعة عاجلة للمخزون","راجع الخانات الناقصة ورتب الخدمة في الوقت المناسب حتى خارج الجدول المخطط."],
          service_stock_today:["Stock service required","Review the machine and plan a refill based on actual stock.","الماكينة تحتاج خدمة","راجع الماكينة ورتب التعبئة حسب المخزون الفعلي."],
          service_coverage_gap:["No active configured backup","The machine needs attention and has no active backup configured. Owner must arrange coverage; no assignment was changed.","لا يوجد بديل نشط","الماكينة تحتاج متابعة ولا يوجد بديل نشط في الإعدادات. على الإدارة ترتيب التغطية دون تغيير تلقائي للتعيين."],
        };
        const d=details[kind];
        if(!d)continue;
        notices.push(simpleNotice(kind,machine.id,clock.day,d[0]+": "+machine.name,d[1],d[2]+": "+machine.name,d[3],"/payroll/service",machine.id));
        if(kind==="service_due_soon"&&operator&&!owners.some(o=>o.id===operator.id)){
          notices.push({...simpleNotice(kind,machine.id,clock.day,d[0]+": "+machine.name,d[1],d[2]+": "+machine.name,d[3],"/operator/routes",machine.id),recipientId:operator.id});
        }
      }
    }
  } catch(error) {
    // An unavailable service review must not stop the existing XY health/sales scan.
    console.warn("[xy-alerts] service outcome review unavailable",error);
  }

  let created = 0;
  let existing = 0;
  // Current XY scans run frequently; most event keys were inserted in an
  // earlier pass. Look up only those exact keys before attempting a write.
  // The partial unique index on event_key is still the concurrency authority:
  // no upsert, no read_at reset, no API change to existing notifications.
  const deliveries=notices.flatMap(notice=>notice.recipientId?[{recipientId:notice.recipientId,notice}]:owners.map(owner=>({recipientId:owner.id,notice})));
  const expectedKeys=deliveries.map(({recipientId,notice})=>xyOperationalAlertEventKey(notice.kind, `${recipientId}:${notice.scope}`, notice.episode));
  const lookup = await knownXyNotificationEventKeys(expectedKeys, async (keys) => {
    const result = await db.from("notifications")
      .select("event_key")
      .in("event_key", keys)
      .limit(keys.length);
    return { data: result.data, error: result.error };
  });
  const existingKeys = lookup.keys;
  if (!lookup.verified) {
    // Read failures must never hide a new alert; fall back to the proven
    // insert + unique-conflict handling used before this optimization.
    console.warn("[xy-alerts] Existing-key lookup unavailable; using safe insert fallback.");
  }
  for (const {recipientId,notice} of deliveries) {
      const eventKey = xyOperationalAlertEventKey(notice.kind, `${recipientId}:${notice.scope}`, notice.episode);
      if (existingKeys.has(eventKey)) { existing++; continue; }
      const { error } = await db.from("notifications").insert({
        user_id: recipientId,
        type: notice.type,
        title: notice.title,
        message: notice.message,
        title_ar: notice.titleAr,
        message_ar: notice.messageAr,
        action_url: notice.url,
        related_route_id: null,
        source_kind: "xy_operational_alert",
        source_id: notice.sourceId ?? null,
        event_key: eventKey,
      });
      if (error?.code === "23505") { existingKeys.add(eventKey); existing++; continue; }
      reportError(error,"persist in-app notification");
      existingKeys.add(eventKey);
      created++;
  }
  return { checked: true, ownerCount: owners.length, created, existing, alerts: notices.length, salesMonitoringReady: salesReady };
}
