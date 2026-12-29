import "server-only";
import { generateSmartRoutePlan } from "@/lib/smart-route-planner";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { ROUTE_RESERVATION_STATUSES } from "@/lib/route-workflow";
import { loadCommercialSignals, type CommercialSignal } from "@/lib/auto-refill-commercial";
import { selectAutoRefillMachines, type AutoRefillCandidate } from "@/lib/auto-refill-candidates";

export async function generateAutomaticRoutePreview(routeDate:string, requestedBy:string|null=null, now=new Date()) {

      const db = getSupabaseAdminClient();
      if (!db) throw new Error("Route planning database unavailable.");
      const localDate = (date: Date) => new Intl.DateTimeFormat("en-CA", {timeZone:"Africa/Tripoli",year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
      if (![localDate(now), localDate(new Date(now.getTime()+86400000))].includes(routeDate)) throw new Error("Automatic preview supports today or tomorrow only.");
      const [settings, queue, machines, activeRoutes, dayRoutes, recentStops, siteContexts] = await Promise.all([
        db.from("refill_route_automation_settings").select("enabled,default_operator_id,max_batch_stops").eq("id",1).single(),
        db.from("refill_service_queue").select("machine_id,urgency,action_date,latest_snapshot_at,stock_percent").eq("state","pending").lte("action_date",routeDate),
        db.from("machines").select("id,name,status,vms_online_status,refill_open_days,refill_policy_notes,location:locations(location_type)").eq("status","active"),
        db.from("route_stops").select("machine_id,route:routes!inner(status)").in("route.status",[...ROUTE_RESERVATION_STATUSES]),
        db.from("route_stops").select("machine_id,route:routes!inner(route_date,status)").eq("route.route_date",routeDate).neq("route.status","cancelled"),
        db.from("route_stops").select("machine_id,completed_at").eq("status","completed").gte("completed_at",new Date(now.getTime()-30*86400000).toISOString()).order("completed_at",{ascending:false}).limit(500),
        db.from("smart_route_machine_context").select("machine_id,location_type"),
      ]);
      if ([settings,queue,machines,activeRoutes,dayRoutes,recentStops,siteContexts].some(r=>r.error)) throw new Error("Could not verify automatic route eligibility. No route was created.");
      if (!settings.data?.enabled) throw new Error("Refill automation is disabled.");
      const operatorId = settings.data.default_operator_id;
      if (!operatorId) throw new Error("Configure a default operator first.");
      const operator = await db.from("team_members").select("id").eq("id",operatorId).eq("active",true).eq("role","operator").maybeSingle();
      if (operator.error || !operator.data) throw new Error("The default operator is not active.");
      const blocked = new Set([...(activeRoutes.data??[]),...(dayRoutes.data??[])].map(row=>String(row.machine_id)));
      const last = new Map<string,string>();
      for(const row of recentStops.data??[]) if(!last.has(String(row.machine_id)) && row.completed_at) last.set(String(row.machine_id),String(row.completed_at));
      const machineMap = new Map((machines.data??[]).map(m=>[String(m.id),m]));
      const siteTypes = new Map((siteContexts.data??[]).map(row=>[String(row.machine_id),String(row.location_type??"")]));
      let commercial = new Map<string,CommercialSignal>();
      try { commercial = await loadCommercialSignals((queue.data??[]).map(q=>String(q.machine_id)),localDate(now),now); }
      catch(error) { console.warn("[auto-refill] Historical sales unavailable, using stock urgency",error); }
      const candidates: AutoRefillCandidate[] = (queue.data??[]).map(q=>{
        const m = machineMap.get(String(q.machine_id));
        const location = Array.isArray(m?.location) ? m?.location[0] : m?.location;
        const siteType = siteTypes.get(String(q.machine_id)) || location?.location_type || null;
        return {machineId:String(q.machine_id),siteType,openingNotes:m?.refill_policy_notes??null,name:m?.name??String(q.machine_id),status:m?.status??null,online:m?.vms_online_status??null,openDays:m?.refill_open_days??null,urgency:q.urgency,actionDate:q.action_date,snapshotAt:q.latest_snapshot_at,stockPercent:q.stock_percent==null?null:Number(q.stock_percent),lastCompletedAt:last.get(String(q.machine_id))??null,blocked:blocked.has(String(q.machine_id)),commercial:commercial.get(String(q.machine_id))};
      });
      const selection = selectAutoRefillMachines(candidates,routeDate,now.getTime(),Number(settings.data.max_batch_stops));
      const {machineIds,excluded,ranking,commercialAvailable}=selection;
      if(!machineIds.length) throw new Error("No eligible machines with verified stock and site access for "+routeDate+". "+excluded.map(row=>row.name+": "+row.reason).join("; ")+". No route was created.");
    const plan = await generateSmartRoutePlan({machineIds,routeDate,operatorId,requestedBy,deterministicOnly:true,demandBasedTargets:true});
      const withProducts = new Set(plan.manualStopItems.filter(item=>item.quantity>0).map(item=>item.machineId));
      const chosen = machineIds.filter(id=>withProducts.has(id));
      if (!chosen.length) throw new Error("No safe product quantities could be allocated. No route was created.");
      const warnings = [...plan.warnings, ...(!commercialAvailable?["Historical sales signals unavailable: selection used stock urgency only."]:[]), ...excluded.map(row=>`${row.name}: ${row.reason}`), ...machineIds.filter(id=>!withProducts.has(id)).map(id=>`Machine ${id}: no safe available product quantities`), ...ranking.filter(row=>row.openingBasis==="weekly_schedule"&&chosen.includes(row.machineId)).map(row=>row.name+": scheduled open; exceptional access changes are not independently confirmed."), "Pilot: verify location access, actual car payload and XY evidence before assigning. No route or stock has been changed."];
      return {...plan,warnings,autoMachineIds:chosen,autoOperatorId:operatorId,autoRanking:ranking.map(({machineId,name,score,openingBasis})=>({machineId,name,score,openingBasis}))};
}

export type AutomaticRoutePreview = Awaited<ReturnType<typeof generateAutomaticRoutePreview>>;
