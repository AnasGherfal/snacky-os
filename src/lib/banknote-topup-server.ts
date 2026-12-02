import "server-only";
import type { getSupabaseAdminClient } from "@/lib/supabase-server";
import { readBanknoteTopup, sameBanknoteTopup, type BanknoteTopup } from "@/lib/banknote-topup";
type Db=NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
/** Caller verifies active authenticated actor and route scope first. */
export async function saveRouteStopBanknoteTopup(db:Db, input:{routeId:string;stopId:string;machineId:string;recordedBy:string;value:BanknoteTopup}) {
  const {data,error}=await db.rpc("record_route_stop_banknote_topup_v1",{
    p_route_id:input.routeId,p_stop_id:input.stopId,p_machine_id:input.machineId,p_recorded_by:input.recordedBy,
    p_notes_added:input.value.amount,p_source:input.value.source,
  });
  if(error)throw new Error("Could not save the banknote declaration: "+error.message);
  const saved=readBanknoteTopup(data);
  if(!saved || !sameBanknoteTopup(saved,input.value))throw new Error("Banknote declaration not confirmed. Retry before completing the stop.");
}
