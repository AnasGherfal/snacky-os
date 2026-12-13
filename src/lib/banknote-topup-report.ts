import "server-only";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { readBanknoteTopup, type BanknoteTopup } from "@/lib/banknote-topup";

export type BanknoteDeclaration = {
  stopId:string;routeId:string;machine:string;operator:string;recorder:string;recordedAt:string;
  collectionId:string|null;value:BanknoteTopup;
};
type Person = {full_name:string|null};
type Raw = {route_stop_id:string;route_id:string;machine_id:string;notes_added:number;source:string;collection_id:string|null;recorded_at:string;
  machine?:{name:string|null}|{name:string|null}[]|null;operator?:Person|Person[]|null;recorder?:Person|Person[]|null};
const first=<T>(r:T|T[]|null|undefined):T|null=>Array.isArray(r)?r[0]??null:r??null;
const fields="route_stop_id,route_id,machine_id,notes_added,source,collection_id,recorded_at,machine:machines(name),operator:team_members!route_stop_banknote_topups_operator_id_fkey(full_name),recorder:team_members!route_stop_banknote_topups_recorded_by_fkey(full_name)";
/** Caller must verify active finance access. Read only scoped receipts and declarations. */
export async function loadBanknoteTopupReport(ids:string[],from:string,to:string) {
  const db=getSupabaseAdminClient();
  if(!db)throw new Error("Banknote declaration reader unavailable");
  const receiptMap=new Map<string,string>();
  for(let i=0;i<ids.length;i+=100){
    const {data,error}=await db.from("route_stop_cash_receipts").select("route_stop_id,collection_id").eq("state","collected").in("collection_id",ids.slice(i,i+100));
    if(error)throw error;
    for(const r of data??[])if(r.collection_id)receiptMap.set(r.route_stop_id,r.collection_id);
  }
  const byStop=new Map<string,Raw>();
  const stopIds=[...receiptMap.keys()];
  for(let i=0;i<stopIds.length;i+=100){
    const {data,error}=await db.from("route_stop_banknote_topups").select(fields).in("route_stop_id",stopIds.slice(i,i+100));
    if(error)throw error;
    for(const r of (data??[]) as unknown as Raw[])byStop.set(r.route_stop_id,r);
  }
  for(let offset=0;;offset+=400){
    if(offset>=20000)throw new Error("Banknote declaration period too large");
    const {data,error}=await db.from("route_stop_banknote_topups").select(fields).gte("recorded_at",from).lt("recorded_at",to).order("recorded_at").order("route_stop_id").range(offset,offset+399);
    if(error)throw error;
    const part=(data??[]) as unknown as Raw[];
    for(const r of part)byStop.set(r.route_stop_id,r);
    if(part.length<400)break;
  }
  const declarations:BanknoteDeclaration[]=[];
  const byCollection=new Map<string,BanknoteDeclaration>();
  for(const r of byStop.values()){
    const value=readBanknoteTopup(r);if(!value)throw new Error("Invalid declaration");
    const d={stopId:r.route_stop_id,routeId:r.route_id,machine:first(r.machine)?.name??r.machine_id,operator:first(r.operator)?.full_name??"Not recorded",recorder:first(r.recorder)?.full_name??"Not recorded",recordedAt:r.recorded_at,collectionId:r.collection_id,value};
    declarations.push(d);
    const collection=receiptMap.get(r.route_stop_id);
    if(collection)byCollection.set(collection,d);
  }
  return {declarations:declarations.sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt)),byCollection};
}

/** Only call with collection IDs already authorized by the caller's cash query/RPC. */
export async function loadCashChangeNotes(ids:string[]):Promise<Map<string,import("@/lib/banknote-topup").CashChangeNotes>> {
  const result=new Map<string,import("@/lib/banknote-topup").CashChangeNotes>();
  if(!ids.length)return result;
  const db=getSupabaseAdminClient();
  if(!db)throw new Error("Banknote declaration reader unavailable");
  const receipts=new Map<string,{collectionId:string;machineId:string}>();
  for(let i=0;i<ids.length;i+=100){
    const {data,error}=await db.from("route_stop_cash_receipts").select("route_stop_id,collection_id,machine_id").eq("state","collected").in("collection_id",ids.slice(i,i+100));
    if(error)throw error;
    for(const r of data??[])if(r.collection_id)receipts.set(r.route_stop_id,{collectionId:r.collection_id,machineId:r.machine_id});
  }
  const stops=[...receipts.keys()];
  const declarations=new Map<string,Raw>();
  for(let i=0;i<stops.length;i+=100){
    const {data,error}=await db.from("route_stop_banknote_topups").select(fields).in("route_stop_id",stops.slice(i,i+100));
    if(error)throw error;
    for(const r of (data??[]) as unknown as Raw[])declarations.set(r.route_stop_id,r);
  }
  for(const [stop,receipt] of receipts){
    const r=declarations.get(stop);
    const value=r&&r.machine_id===receipt.machineId?readBanknoteTopup(r):null;
    const summary=result.get(receipt.collectionId)??{declaredAmount:0,sameBagAmount:0,otherFundsAmount:0,unlinkedAmount:0,recordedStops:0,missingStops:0};
    if(!value||!r)summary.missingStops++;
    else {
      summary.recordedStops++;
      summary.declaredAmount+=value.amount;
      if(value.source==="other_funds")summary.otherFundsAmount+=value.amount;
      if(value.source==="collected_cash"){
        if(r.collection_id===receipt.collectionId)summary.sameBagAmount+=value.amount;
        else summary.unlinkedAmount+=value.amount;
      }
    }
    result.set(receipt.collectionId,summary);
  }
  return result;
}
