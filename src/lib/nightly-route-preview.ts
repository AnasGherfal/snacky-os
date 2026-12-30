import "server-only";
import { reusablePreview } from "@/lib/route-evidence";
import { tripoliRouteDate } from "@/lib/tripoli-route-date";
import { siteOpeningDecision } from "@/lib/auto-refill-candidates";
import { ROUTE_RESERVATION_STATUSES } from "@/lib/route-workflow";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { generateAutomaticRoutePreview, type AutomaticRoutePreview } from "@/lib/automatic-route-preview";

export function tripoliPreviewDay(now=new Date()) {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Tripoli",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const part=(key:string)=>parts.find(p=>p.type===key)?.value??"";
  return {date:tripoliRouteDate(now),hour:Number(part("hour"))};
}
// Do not reuse previews made before the current visit-benefit policy.
const PREVIEW_POLICY_VERSION=6;
type PreparedPreview={id:string;routeDate:string;createdAt:string;plan:AutomaticRoutePreview};
async function eligibleOperator(date:string){
  const db=getSupabaseAdminClient();
  if(!db)return null;
  const {data:s,error}=await db.from("refill_route_automation_settings").select("enabled,default_operator_id").eq("id",1).maybeSingle();
  if(error||!s?.enabled||!s.default_operator_id)return null;
  // Any noncancelled assignment to the operator (or unassigned route) on the
  // date is a reason not to prepare an additional plan.
  const existing=await db.from("routes").select("id").eq("route_date",date).neq("status","cancelled").or("operator_id.eq."+s.default_operator_id+",operator_id.is.null").limit(1);
  if(existing.error||existing.data?.length)return null;
  return {db,operatorId:String(s.default_operator_id)};
}

export async function loadPreparedRoutePreview(date:string):Promise<PreparedPreview|null>{
  const ctx=await eligibleOperator(date);
  if(!ctx)return null;
  const result=await ctx.db.from("smart_route_plan_audits").select("id,created_at,route_date,plan").eq("route_date",date).eq("operator_id",ctx.operatorId).contains("data_freshness",{scheduled_preview:true,preview_policy_version:PREVIEW_POLICY_VERSION}).order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(result.error||!result.data)return null;
  const plan=result.data.plan as AutomaticRoutePreview;
  if(!plan||!Array.isArray(plan.autoMachineIds)||!plan.autoMachineIds.length||!Array.isArray(plan.manualStopItems)||!plan.manualStopItems.length||plan.autoOperatorId!==ctx.operatorId||!plan.freshness?.generatedAt)return null;
  // Machine status may change independently of preview generation. A cached
  // plan containing any deactivated machine is no longer safe to reuse.
  const [active,contexts,assigned,sameDay]=await Promise.all([
    ctx.db.from("machines").select("id,refill_open_days,refill_policy_notes,location:locations(location_type)").in("id",plan.autoMachineIds).eq("status","active"),
    ctx.db.from("smart_route_machine_context").select("machine_id,location_type").in("machine_id",plan.autoMachineIds),
    ctx.db.from("route_stops").select("machine_id,route:routes!inner(status)").in("machine_id",plan.autoMachineIds).in("route.status",[...ROUTE_RESERVATION_STATUSES]),
    ctx.db.from("route_stops").select("machine_id,route:routes!inner(route_date,status)").in("machine_id",plan.autoMachineIds).eq("route.route_date",date).neq("route.status","cancelled"),
  ]);
  if([active,contexts,assigned,sameDay].some(r=>r.error)||(active.data??[]).length!==new Set(plan.autoMachineIds).size||assigned.data?.length||sameDay.data?.length)return null;
  const types=new Map((contexts.data??[]).map(r=>[String(r.machine_id),String(r.location_type??"")]));
  if((active.data??[]).some(m=>{const location=Array.isArray(m.location)?m.location[0]:m.location;return !siteOpeningDecision({openDays:m.refill_open_days,openingNotes:m.refill_policy_notes,siteType:types.get(String(m.id))||location?.location_type||null},date).eligible;}))return null;
  if(!reusablePreview(plan.freshness.generatedAt,plan.freshness.latestStockAt,Date.now()))return null;
  return {id:String(result.data.id),routeDate:String(result.data.route_date),createdAt:String(result.data.created_at),plan};
}

// Invoked only by the existing authenticated XY scheduler, after stock/queue
// refresh. No route creation, reservation, pickup or notification side effects.
// Recalculate at most once per hour in the morning until a route exists.
export async function prepareNightlyRoutePreview(now=new Date(),forceFresh=false){
  const {date,hour}=tripoliPreviewDay(now);
  if(!forceFresh&&(hour<0||hour>=10))return null;
  const ctx=await eligibleOperator(date);
  if(!ctx)return null;
  const previous=forceFresh?null:await loadPreparedRoutePreview(date);
  if(previous&&now.getTime()-Date.parse(previous.createdAt)<60*60*1000)return previous;
  const plan=await generateAutomaticRoutePreview(date,null,now);
  // Reject stale or operator-changed results and recheck duplicate assignments
  // after potentially lengthy planning. Proposals never reserve inventory.
  const checked=await eligibleOperator(date);
  if(!checked||checked.operatorId!==plan.autoOperatorId)return null;
  const result=await checked.db.from("smart_route_plan_audits").insert({
    requested_by:null,route_date:date,operator_id:plan.autoOperatorId,machine_ids:plan.autoMachineIds,
    planner_mode:plan.plannerMode,model:plan.model,demand_source:plan.demandSource,
    data_freshness:{scheduled_preview:true,preview_policy_version:PREVIEW_POLICY_VERSION,generated_at:plan.freshness.generatedAt},plan,warnings:plan.warnings,
  }).select("id,created_at").single();
  if(result.error||!result.data)throw new Error("Could not save scheduled route preview");
  return {id:String(result.data.id),routeDate:date,createdAt:String(result.data.created_at),plan};
}
