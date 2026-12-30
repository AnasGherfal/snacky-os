import "server-only";
import { tripoliRouteDate } from "@/lib/tripoli-route-date";
import { ensureFreshXyRoutePlanningData } from "@/lib/xy-vms-sync";
import { generateSmartRoutePlan } from "@/lib/smart-route-planner";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { ROUTE_RESERVATION_STATUSES } from "@/lib/route-workflow";
import { loadVisitSignals, estimatePickupBenefit, type VisitSignal } from "@/lib/auto-refill-commercial";
import { selectAutoRefillMachines, sellingExposure, materialVisitBenefit, siteOpeningDecision, type AutoRefillCandidate } from "@/lib/auto-refill-candidates";

export async function generateAutomaticRoutePreview(routeDate:string, requestedBy:string|null=null, now=new Date()) {

      const db = getSupabaseAdminClient();
      if (!db) throw new Error("Route planning database unavailable.");
      const today=tripoliRouteDate(now), tomorrow=tripoliRouteDate(now,1);
      if (![today,tomorrow].includes(routeDate)) throw new Error(`Choose ${today} or ${tomorrow} (Tripoli time). Selected: ${routeDate}.`);
      // Refresh before ranking, not only after locations have been chosen.
      await ensureFreshXyRoutePlanningData().catch(error=>console.warn("[auto-refill] XY refresh unavailable; verified recent stock required",error));
      const observedNow=new Date(Math.max(now.getTime(),Date.now()));
      const [settings, queue, machines, activeRoutes, dayRoutes, recentStops, siteContexts] = await Promise.all([
        db.from("refill_route_automation_settings").select("enabled,default_operator_id").eq("id",1).single(),
        db.from("refill_service_queue").select("machine_id,urgency,action_date,latest_snapshot_at,stock_percent").eq("state","pending"),
        db.from("machines").select("id,name,status,vms_online_status,refill_open_days,refill_policy_notes,refill_critical_percent,location:locations(location_type)").eq("status","active"),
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
      const siteTypes = new Map((siteContexts.data??[]).map(row=>[String(row.machine_id),String(row.location_type??"")]));
      const queueByMachine=new Map((queue.data??[]).map(q=>[String(q.machine_id),q]));
      const rows=(machines.data??[]).map(m=>{
        const location=Array.isArray(m.location)?m.location[0]:m.location;
        return {machineId:String(m.id),name:m.name??String(m.id),status:m.status,online:m.vms_online_status,siteType:siteTypes.get(String(m.id))||location?.location_type||null,openingNotes:m.refill_policy_notes??null,openDays:m.refill_open_days??null,criticalPercent:Number(m.refill_critical_percent??15)};
      });
      const horizons=new Map(rows.map(m=>[m.machineId,sellingExposure(m,routeDate,now)]));
      // No arbitrary count, and no silent fallback to taking every pending stop.
      const commercial:Map<string,VisitSignal>=await loadVisitSignals(rows.map(m=>m.machineId),today,observedNow,horizons);
      const candidates:AutoRefillCandidate[]=rows.map(m=>{
        const q=queueByMachine.get(m.machineId),signal=commercial.get(m.machineId);
        const criticalStock=!!signal&&signal.stockPercent<=m.criticalPercent;
        const predicted=!!signal&&signal.expectedShortfallUnits>=1;
        return {...m,urgency:criticalStock?"fill_now":predicted?"fill_today":q?.urgency??"monitor",actionDate:predicted||criticalStock?routeDate:q?.action_date??routeDate,snapshotAt:signal?.snapshotAt??null,stockPercent:signal?.stockPercent??null,lastCompletedAt:last.get(m.machineId)??null,blocked:blocked.has(m.machineId),commercial:signal,visitNeed:signal?{expectedShortfallUnits:signal.expectedShortfallUnits,hasDemandEvidence:signal.hasDemandEvidence,criticalStock}:undefined};
      });
      const selection=selectAutoRefillMachines(candidates,routeDate,observedNow.getTime(),null);
      const {machineIds,excluded,ranking,commercialAvailable}=selection;
      if(!machineIds.length) throw new Error("No eligible machines with verified stock and site access for "+routeDate+". "+excluded.map(row=>row.name+": "+row.reason).join("; ")+". No route was created.");
      let plan=await generateSmartRoutePlan({machineIds,routeDate,operatorId,requestedBy,deterministicOnly:true,demandBasedTargets:true});
      const deferred=new Map<string,string>(excluded.map(row=>[row.machineId,row.reason]));
      const benefit=new Map<string,ReturnType<typeof estimatePickupBenefit>>();
      const choose=(ids:string[])=>ids.filter(id=>{
        const items=plan.manualStopItems.filter(item=>item.machineId===id&&item.quantity>0);
        if(!items.length){deferred.set(id,"No safe available pickup");return false;}
        const signal=commercial.get(id),candidate=candidates.find(m=>m.machineId===id);
        if(!signal||!candidate){deferred.set(id,"Missing verified forecast");return false;}
        const impact=estimatePickupBenefit(signal.forecastSkus,items);
        benefit.set(id,impact);
        if(candidate.visitNeed?.criticalStock||!signal.hasDemandEvidence)return true;
        const worthwhile=(impact.recoveredUnits>=1||impact.protectedProfit>0)&&materialVisitBenefit({...candidate,commercial:{...signal,grossProfitAtRisk:impact.protectedProfit},visitNeed:{expectedShortfallUnits:impact.recoveredUnits,hasDemandEvidence:true,criticalStock:false}});
        if(!worthwhile)deferred.set(id,"Available pickup would protect too little demand to justify a visit");
        return worthwhile;
      });
      let chosen=choose(machineIds);
      // Reallocate the released warehouse stock among remaining stops.
      // Each iteration strictly reduces the candidate set.
      let allocatedIds=machineIds;
      while(chosen.length&&chosen.length<allocatedIds.length){
        allocatedIds=chosen;
        plan=await generateSmartRoutePlan({machineIds:allocatedIds,routeDate,operatorId,requestedBy,deterministicOnly:true,demandBasedTargets:true});
        chosen=choose(allocatedIds);
      }
      if(!chosen.length)throw new Error("No worthwhile refill with verified available stock. "+Array.from(deferred,([id,reason])=>(rows.find(m=>m.machineId===id)?.name??id)+": "+reason).join("; ")+". No route was created.");
      const withProducts=new Set(plan.manualStopItems.filter(item=>item.quantity>0).map(item=>item.machineId));
      const warnings = [...plan.warnings, ...(!commercialAvailable?["Historical sales signals unavailable: selection used stock urgency only."]:[]), ...excluded.map(row=>`${row.name}: ${row.reason}`), ...machineIds.filter(id=>!withProducts.has(id)).map(id=>`Machine ${id}: no safe available product quantities`), ...ranking.filter(row=>row.openingBasis==="weekly_schedule"&&chosen.includes(row.machineId)).map(row=>row.name+": scheduled open; exceptional access changes are not independently confirmed."), ...ranking.filter(row=>row.connectivity!=="online"&&chosen.includes(row.machineId)).map(row=>row.name+": XY "+row.connectivity+" at planning time; included using recent verified stock. Check the machine and reconcile actual lane quantities at service."), "Pilot: verify location access, actual car payload and XY evidence before assigning. No route or stock has been changed."];
      const activeCheck=await db.from("machines").select("id,refill_open_days,refill_policy_notes").in("id",chosen).eq("status","active");
      if(activeCheck.error||(activeCheck.data??[]).length!==chosen.length||(activeCheck.data??[]).some(m=>!siteOpeningDecision({openDays:m.refill_open_days,openingNotes:m.refill_policy_notes,siteType:rows.find(r=>r.machineId===m.id)?.siteType},routeDate).eligible))throw new Error("Machine service status changed during planning. Refresh and retry; no route was created.");
      const chosenSet=new Set(chosen);
      const demandRisk=rows.map(row=>{const s=commercial.get(row.machineId),b=benefit.get(row.machineId);return {machineId:row.machineId,name:row.name,stockPercent:s?.stockPercent??null,lastCompletedAt:last.get(row.machineId)??null,estimatedNetProfitAtRisk:s?.grossProfitAtRisk??null,rawSkuProfitAtRisk:s?.rawSkuProfitAtRisk??null,substitutionRecoveryUnits:s?.substitutionRecoveryUnits??null,expectedShortfallUnits:s?.expectedShortfallUnits??null,protectedProfit:chosenSet.has(row.machineId)?b?.protectedProfit??null:null,selected:chosenSet.has(row.machineId),pickupUnits:chosenSet.has(row.machineId)?plan.manualStopItems.filter(i=>i.machineId===row.machineId).reduce((sum,i)=>sum+i.quantity,0):0,reason:chosenSet.has(row.machineId)?(candidates.find(c=>c.machineId===row.machineId)?.visitNeed?.criticalStock?"Critical stock; refill required":s?.hasDemandEvidence?"Meaningful demand protected by available pickup":"Stock urgency; limited demand evidence"):deferred.get(row.machineId)??"Not selected"};});
      return {...plan,autoDemandRisk:demandRisk,manualStopItems:plan.manualStopItems.filter(item=>chosenSet.has(item.machineId)),slotAssignments:plan.slotAssignments.filter(item=>chosenSet.has(item.machineId)),substitutions:plan.substitutions.filter(item=>chosenSet.has(item.machineId)),assortmentOpportunities:plan.assortmentOpportunities?.filter(item=>chosenSet.has(item.machineId)),merchandisingReview:plan.merchandisingReview?.filter(item=>chosenSet.has(item.machineId)),warnings:[...warnings,...(demandRisk.some(s=>(s.substitutionRecoveryUnits??0)>0)?["Demand forecast allows up to 50% of an unavailable flavor’s expected demand to switch to comparable flavors with verified spare stock. This is an estimate, not measured customer substitution."]:[]),...machineIds.filter(id=>!chosenSet.has(id)).map(id=>(rows.find(m=>m.machineId===id)?.name??id)+": "+(deferred.get(id)??"Deferred"))],autoMachineIds:chosen,autoOperatorId:operatorId,autoRanking:ranking.map(({machineId,name,score,openingBasis,connectivity})=>({machineId,name,score,openingBasis,connectivity}))};
}

export type AutomaticRoutePreview = Awaited<ReturnType<typeof generateAutomaticRoutePreview>>;
