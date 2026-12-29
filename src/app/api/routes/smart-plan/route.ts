import { NextResponse } from "next/server";

import { getCurrentProfile } from "@/lib/auth";
import { canAccessPath } from "@/lib/authz";
import { generateSmartRoutePlan } from "@/lib/smart-route-planner";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { ROUTE_RESERVATION_STATUSES } from "@/lib/route-workflow";
import { loadCommercialSignals, type CommercialSignal } from "@/lib/auto-refill-commercial";
import { selectAutoRefillMachines, type AutoRefillCandidate } from "@/lib/auto-refill-candidates";

type SmartPlanPayload = {
  machineIds?: string[];
  autoSelect?: boolean;
  routeDate?: string;
  operatorId?: string | null;
};

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile || !canAccessPath({
    id: profile.id,
    role: profile.role,
    roles: profile.roles,
    canAddProducts: profile.can_add_products,
    teamMemberId: profile.team_member_id,
    activeStatus: profile.active_status,
  }, "/routes/new")) {
    return jsonError("You are not authorized to generate route plans.", 403);
  }

  let payload: SmartPlanPayload;
  try {
    payload = await request.json();
  } catch {
    return jsonError("Invalid smart route request.");
  }

  let machineIds = Array.from(new Set((Array.isArray(payload.machineIds) ? payload.machineIds : []).map(String).filter(Boolean)));
  const routeDate = String(payload.routeDate ?? "").trim();
  let operatorId = String(payload.operatorId ?? "").trim() || null;

  if (!machineIds.length && !payload.autoSelect) return jsonError("Choose at least one machine first.");
  if (!routeDate) return jsonError("Route date is required.");

  try {
    let excluded: {machineId:string;name:string;reason:string}[] = [];
    let ranking: ReturnType<typeof selectAutoRefillMachines>["ranking"] = [];
    let commercialAvailable = false;
    if (payload.autoSelect === true) {
      const db = getSupabaseAdminClient();
      if (!db) return jsonError("Route planning database unavailable.", 503);
      const now = new Date();
      const localDate = (date: Date) => new Intl.DateTimeFormat("en-CA", {timeZone:"Africa/Tripoli",year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
      if (![localDate(now), localDate(new Date(now.getTime()+86400000))].includes(routeDate)) return jsonError("Automatic preview supports today or tomorrow only.");
      const [settings, queue, machines, activeRoutes, dayRoutes, recentStops] = await Promise.all([
        db.from("refill_route_automation_settings").select("enabled,default_operator_id,max_batch_stops").eq("id",1).single(),
        db.from("refill_service_queue").select("machine_id,urgency,action_date,latest_snapshot_at,stock_percent").eq("state","pending").lte("action_date",routeDate),
        db.from("machines").select("id,name,status,vms_online_status,refill_open_days").eq("status","active"),
        db.from("route_stops").select("machine_id,route:routes!inner(status)").in("route.status",[...ROUTE_RESERVATION_STATUSES]),
        db.from("route_stops").select("machine_id,route:routes!inner(route_date,status)").eq("route.route_date",routeDate).neq("route.status","cancelled"),
        db.from("route_stops").select("machine_id,completed_at").eq("status","completed").gte("completed_at",new Date(now.getTime()-30*86400000).toISOString()).order("completed_at",{ascending:false}).limit(500),
      ]);
      if ([settings,queue,machines,activeRoutes,dayRoutes,recentStops].some(r=>r.error)) return jsonError("Could not verify automatic route eligibility. No route was created.",503);
      if (!settings.data?.enabled) return jsonError("Refill automation is disabled.");
      operatorId = settings.data.default_operator_id;
      if (!operatorId) return jsonError("Configure a default operator first.");
      const operator = await db.from("team_members").select("id").eq("id",operatorId).eq("active",true).eq("role","operator").maybeSingle();
      if (operator.error || !operator.data) return jsonError("The default operator is not active.");
      const blocked = new Set([...(activeRoutes.data??[]),...(dayRoutes.data??[])].map(row=>String(row.machine_id)));
      const last = new Map<string,string>();
      for(const row of recentStops.data??[]) if(!last.has(String(row.machine_id)) && row.completed_at) last.set(String(row.machine_id),String(row.completed_at));
      const machineMap = new Map((machines.data??[]).map(m=>[String(m.id),m]));
      let commercial = new Map<string,CommercialSignal>();
      try { commercial = await loadCommercialSignals((queue.data??[]).map(q=>String(q.machine_id)),localDate(now),now); }
      catch(error) { console.warn("[auto-refill] Historical sales unavailable, using stock urgency",error); }
      const candidates: AutoRefillCandidate[] = (queue.data??[]).map(q=>{
        const m = machineMap.get(String(q.machine_id));
        return {machineId:String(q.machine_id),name:m?.name??String(q.machine_id),status:m?.status??null,online:m?.vms_online_status??null,openDays:m?.refill_open_days??null,urgency:q.urgency,actionDate:q.action_date,snapshotAt:q.latest_snapshot_at,stockPercent:q.stock_percent==null?null:Number(q.stock_percent),lastCompletedAt:last.get(String(q.machine_id))??null,blocked:blocked.has(String(q.machine_id)),commercial:commercial.get(String(q.machine_id))};
      });
      const selection = selectAutoRefillMachines(candidates,routeDate,now.getTime(),Number(settings.data.max_batch_stops));
      machineIds=selection.machineIds;
      excluded=selection.excluded;
      ranking=selection.ranking;
      commercialAvailable=selection.commercialAvailable;
      if(!machineIds.length) return jsonError("No eligible machines with fresh stock and an open schedule. Check the refill queue; no route was created.");
    }
    const plan = await generateSmartRoutePlan({
      machineIds,
      routeDate,
      operatorId,
      requestedBy: profile.team_member_id ?? null,
      deterministicOnly: payload.autoSelect === true,
      demandBasedTargets: payload.autoSelect === true,
    });
    if (payload.autoSelect === true) {
      const withProducts = new Set(plan.manualStopItems.filter(item=>item.quantity>0).map(item=>item.machineId));
      const chosen = machineIds.filter(id=>withProducts.has(id));
      if (!chosen.length) return jsonError("No safe product quantities could be allocated. No route was created.");
      const warnings = [...plan.warnings, ...(!commercialAvailable?["Historical sales signals unavailable: selection used stock urgency only."]:[]), ...excluded.map(row=>`${row.name}: ${row.reason}`), ...machineIds.filter(id=>!withProducts.has(id)).map(id=>`Machine ${id}: no safe available product quantities`), "Pilot: verify location access, actual car payload and XY evidence before assigning. No route or stock has been changed."];
      return NextResponse.json({...plan,warnings,autoMachineIds:chosen,autoOperatorId:operatorId,autoRanking:ranking.map(({machineId,name,score})=>({machineId,name,score}))});
    }
    return NextResponse.json(plan);
  } catch (error) {
    console.error("[smart-route] Plan generation failed", {
      machineIds,
      routeDate,
      operatorId,
      error,
    });
    return jsonError(
      error instanceof Error ? error.message : "Could not generate a smart route plan.",
      500,
    );
  }
}
