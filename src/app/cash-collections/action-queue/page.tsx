import Link from "next/link";
import {redirect} from "next/navigation";
import {DataTable,EmptyState,PageHeader,SecondaryButton,StatusBadge} from "@/components/ui";
import {getAuthenticatedSupabaseServerClient,getCurrentProfile} from "@/lib/auth";
import {hasAnyRole} from "@/lib/authz";
import {lyd} from "@/lib/format";
import {verifiedCashExpectation,cashQueueControls,prioritizeCashQueueRows} from "@/lib/cash-custody";
import {currentLibyaCashMonth} from "@/lib/cash-current-period";
import {savedOwnerVmsForCollection} from "@/lib/cash-vms-window";
import {getXyLiveSalesConfig} from "@/lib/xy-live-sales-sync";
import {CASH_ELIGIBLE_VMS_BATCH_STATUSES} from "@/lib/vms-cash-source";

export const dynamic="force-dynamic";

function fmt(value:unknown){
 if(!value)return "-";
 const d=new Date(String(value));
 return Number.isNaN(d.getTime())?String(value):new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Tripoli"}).format(d);
}
function actionFor(row:any,control:ReturnType<typeof cashQueueControls>){
 const ownerXY=savedOwnerVmsForCollection(row);
 if(row.reconciliation_status==="variance_review")return verifiedCashExpectation(row)===null && !control.alerts.some(a=>a.label==="Seal exception")
  ? {key:"source",label:ownerXY?"Counted cash · XY owner report entered; source/bag evidence pending":"Counted cash · XY source/bag evidence pending",tone:"amber"}
  : {key:"variance",label:"Owner variance decision",tone:"rose"};
 if(row.custody_status==="removed")return {key:"receive",label:"Receive into storage",tone:"amber"};
 if(row.custody_status==="in_storage")return {key:"count",label:"Count stored cash",tone:"amber"};
 if(row.custody_status==="counted"&&row.reconciliation_status==="pending")return {key:"vms",label:ownerXY?"XY cash entered · formal verification pending":"Compare with VMS",tone:"sky"};
 return {key:"other",label:"Review",tone:"slate"};
}
function money(value:unknown){return value===null||value===undefined?"-":lyd(Number(value));}

export default async function CashActionQueuePage(){
 const profile=await getCurrentProfile();
 if(!profile||profile.active_status!=="active"||!hasAnyRole(profile,["owner","admin"]))redirect("/unauthorized");
 const db=await getAuthenticatedSupabaseServerClient();
 if(!db)return <EmptyState title="Cash Action Queue unavailable" body="The signed-in database session is unavailable."/>;

 const cutoff=currentLibyaCashMonth().startTimestamp;
 const liveSalesConfig=getXyLiveSalesConfig();
 const {data,error,count}=await db.from("cash_collections")
  .select("id,cash_bag_id,collected_at,custody_status,reconciliation_status,review_status,actual_cash_collected,vms_expected_cash,expected_source,expected_calculated_at,variance,storage_received_at,storage_seal_condition,count_seal_condition,operator:team_members!cash_collections_operator_id_fkey(full_name),machine_links:cash_collection_machines(expectation_metadata,machine:machines(name,machine_code,location:locations(name)))",{count:"exact"})
  .is("voided_at",null)
  .gte("collected_at",cutoff)
  .or("custody_status.in.(removed,in_storage,counted),reconciliation_status.eq.variance_review")
  .order("collected_at",{ascending:true}).order("id",{ascending:true})
  .limit(300);

 if(error){
  console.error("[cash-action-queue] load failed",error);
  return <EmptyState title="Cash Action Queue unavailable" body="Snacky OS could not load current cash controls."/>;
 }

 const incompleteRead = count === null || count === undefined || count !== (data??[]).length;
 // Only checks transaction-level successful sales used by cash reconciliation.
 // Other VMS/XY dashboards may use different sources and remain unaffected.
 const [recentPaymentTime, recentDeliveryTime] = await Promise.all([
  db.from("vms_transactions_raw").select("id, batch:vms_import_batches!inner(id)")
   .in("batch.status",[...CASH_ELIGIBLE_VMS_BATCH_STATUSES]).is("batch.deleted_at",null)
   .eq("transaction_status","successful_sale").not("mapped_machine_id","is",null)
   .gte("payment_time",cutoff).limit(1),
  db.from("vms_transactions_raw").select("id, batch:vms_import_batches!inner(id)")
   .in("batch.status",[...CASH_ELIGIBLE_VMS_BATCH_STATUSES]).is("batch.deleted_at",null)
   .eq("transaction_status","successful_sale").not("mapped_machine_id","is",null)
   .gte("delivery_time",cutoff).limit(1),
 ]);
 const rawCashSourceFreshness = recentPaymentTime.error || recentDeliveryTime.error ? "unverified"
  : (recentPaymentTime.data?.length || recentDeliveryTime.data?.length) ? "recent" : "stale";
 const now=new Date();
 const rows=(data??[]).map((row:any)=>{
  const control=cashQueueControls(row,now);
  return {...row,control,action:actionFor(row,control)};
 });
 const actionable=prioritizeCashQueueRows(rows.filter((row:any)=>["receive","count","vms","variance","source"].includes(row.action.key)));
 const buckets={
  receive:actionable.filter((r:any)=>r.action.key==="receive"),
  count:actionable.filter((r:any)=>r.action.key==="count"),
  vms:actionable.filter((r:any)=>r.action.key==="vms"),
  variance:actionable.filter((r:any)=>r.action.key==="variance"),
  source:actionable.filter((r:any)=>r.action.key==="source"),
  handoffOverdue:actionable.filter((r:any)=>r.control.handoffOverdue),
  countOverdue:actionable.filter((r:any)=>r.control.countOverdue),
  overdue:actionable.filter((r:any)=>r.control.openThreeDays),
 };
 // Every summary card links to an actual unique row, including age-based buckets.
 const firstAction=(items:typeof actionable)=>items.length ? "#cash-action-"+items[0].id : "#all-current";
 const visibleCards=[
  ["Storage handoff overdue · 2h+",buckets.handoffOverdue.length,firstAction(buckets.handoffOverdue)],
  ["Physical count overdue · 24h+",buckets.countOverdue.length,firstAction(buckets.countOverdue)],
  ["Verified variance / physical exception",buckets.variance.length,firstAction(buckets.variance)],
  ["Counted · XY/bag evidence needed",buckets.source.length,firstAction(buckets.source)],
  ["Waiting for physical count",buckets.count.length,firstAction(buckets.count)],
  ["Waiting for storage receipt",buckets.receive.length,firstAction(buckets.receive)],
  ["Waiting for VMS comparison",buckets.vms.length,firstAction(buckets.vms)],
  ["Open 3+ days",buckets.overdue.length,firstAction(buckets.overdue)],
 ].filter(([,count])=>Number(count)>0) as Array<[string,number,string]>;

 return <div className="space-y-6">
  <PageHeader title="Cash Action Queue" subtitle="Current cash only — this month's removals. Legacy backlog stays in Data Health and does not pollute today's operating queue." action={<div className="flex flex-wrap gap-2"><SecondaryButton href="/cash-collections/count">Count current cash</SecondaryButton><SecondaryButton href="/cash-collections">Cash Custody</SecondaryButton><SecondaryButton href="/operations-health">Data Health</SecondaryButton></div>}/>

  {rawCashSourceFreshness === "stale" && buckets.vms.length ? (
   <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
    <strong>No recent eligible raw sales for automatic cash reconciliation</strong>
    <p className="mt-1">No successful mapped raw VMS transaction from an imported, non-deleted batch was found since the start of this Libya cash month. Archived/deleted raw rows are not usable cash evidence. This does not mean machines had no sales: live XY and other imports may use different sources. Verify the transaction export, machine mapping, source batch and dates before relying on an automatic expectation. A documented total for the whole bag is the existing fallback.</p>
    <p className="mt-2 font-medium">{liveSalesConfig.ready
      ? "XY live-sales settings are present; verify authentication, recent sync results, and transaction completeness."
      : "XY live-sales is not ready. Review the server-only connection settings before attempting any automatic cash comparison."}</p>
    <p className="mt-1 text-xs">The rolling live-sales sync is configured for the last {liveSalesConfig.lookbackHours} hours; it does not reconstruct older missing cash periods.</p>
    <div className="mt-2 flex flex-wrap gap-4">
      <Link className="underline" href="/admin/vms-api">Open XY Live Sales setup</Link>
      <Link className="underline" href="/vms-import">Review manual transaction imports</Link>
    </div>
   </div>
  ) : rawCashSourceFreshness === "unverified" && buckets.vms.length ? (
   <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">Transaction-level VMS freshness could not be checked. Do not treat the raw source as confirmed current.</div>
  ) : null}

  {incompleteRead?<div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Some current cash records were not loaded. The cards below describe the loaded rows only; do not treat their counts as complete. Review the full cash custody list.</div>:null}

  {visibleCards.length?<section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{visibleCards.map(([label,count,href])=><Link key={label} href={href} className="rounded-xl border border-amber-200 bg-amber-50 p-4"><div className="text-xs font-medium text-slate-600">{label}</div><strong className="mt-1 block text-3xl">{count}</strong></Link>)}</section>:<div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-800">{incompleteRead?"Loaded cash records contain no current actions, but the full queue is not yet verified.":"No current cash actions need attention."}</div>}

  <section className="surface-card" id="all-current">
   <div className="mb-4"><h2 className="text-lg font-semibold">Current actions</h2><p className="mt-1 text-sm text-slate-500">Current month: critical controls first, then overdue counts and older unresolved work. Storage handoff is due within 2 hours of removal; physical counting within 24 hours of storage receipt. Delays are custody controls, not evidence of missing money. Use Count current cash to save actual money to the existing removal; XY may be reviewed later.</p></div>
   {!actionable.length?<EmptyState title={incompleteRead?"Loaded cash slice has no actions":"Current cash is clear"} body={incompleteRead?"The full queue could not be verified; review the full cash custody list.":"No unresolved cash from this month's removals requires action."}/>:
   <DataTable headers={["Time & controls","Bag","Collector","Stage","Counted","XY cash entered","Official expected","Difference / review","Next action"]}>{actionable.map((row:any)=>{
    const machines=(row.machine_links??[]).map((x:any)=>x.machine?.location?.name??x.machine?.name??x.machine?.machine_code).filter(Boolean);
    const ownerXY=savedOwnerVmsForCollection(row);
    return <tr key={row.id} id={"cash-action-"+row.id} className={row.control.priority===3?"scroll-mt-24 bg-rose-50/40":row.control.priority>0?"scroll-mt-24 bg-amber-50/40":"scroll-mt-24"}>
      <td>
        <div className="text-sm font-semibold">Removed {row.control.removalAge===null?"—":row.control.removalAge+" ago"}</div>
        {row.custody_status==="in_storage"?<div className="text-xs text-slate-600">In storage {row.control.stageAge===null?"· receipt time unavailable":row.control.stageAge}</div>:null}
        {row.control.alerts.map((alert:ReturnType<typeof cashQueueControls>["alerts"][number])=><div key={alert.label} className={alert.severity==="critical"?"mt-2 text-xs font-semibold text-rose-800":"mt-2 text-xs font-medium text-amber-900"}>{alert.label}<div className="font-normal">{alert.detail}</div></div>)}
      </td>
      <td><div className="font-semibold">{row.cash_bag_id??row.id.slice(0,8)}</div><div className="max-w-xs text-xs text-slate-500">{machines.length?machines.join(" · "):"Cash batch"} · {fmt(row.collected_at)}</div></td>
      <td>{row.operator?.full_name??"-"}</td>
      <td><div className="flex flex-wrap gap-1"><StatusBadge status={row.custody_status}/><StatusBadge status={row.reconciliation_status}/></div></td>
      <td>{money(row.actual_cash_collected)}</td>
      <td>{ownerXY?<div><Link href={"/cash-collections/compare?collection="+row.id} className="font-semibold text-emerald-800 underline">{money(ownerXY.vms_cash_lyd)}</Link><div className="text-xs text-slate-600">Owner-entered · {ownerXY.quality==="provisional"?"provisional":"recorded window"}</div></div>:"Not entered"}</td>
      <td>{verifiedCashExpectation(row)===null?"Not formally verified":money(verifiedCashExpectation(row))}</td>
      <td className={verifiedCashExpectation(row)!==null&&Number(row.variance??0)!==0?"font-semibold text-rose-700":""}>{verifiedCashExpectation(row)===null?(ownerXY?<span>{money(ownerXY.difference_lyd)} <span className="text-xs text-slate-600">(owner report, not proven shortage)</span></span>:"—"):row.variance===null||row.variance===undefined?"—":money(row.variance)}</td>
      <td><div className="space-y-2"><div className="text-sm font-semibold">{row.action.label}</div>{ownerXY?<Link href={"/cash-collections/compare?collection="+row.id} className="text-sm font-semibold text-emerald-800 underline">View saved XY comparison</Link>:null}<Link href={"/cash-collections/"+row.id} className="btn-primary inline-flex px-3 py-2">Open & complete</Link></div></td>
    </tr>})}</DataTable>}
  </section>

  {buckets.source.length?<section className="rounded-xl border border-amber-200 bg-amber-50 p-4" id="source">
   <strong className="text-amber-950">Already counted · source or bag-ID evidence still to verify</strong>
   <p className="mt-1 text-sm text-amber-900">These physical cash counts are already recorded. A legacy variance flag without a dated verified expected amount is not a shortage. A digital UNNUMBERED bag reference is not proof of a damaged seal. Do not count the same cash a second time.</p>
  </section>:null}
  {buckets.variance.length?<section className="rounded-xl border border-rose-200 bg-rose-50 p-4" id="variance"><strong className="text-rose-900">Verified variance or material custody exception</strong><p className="mt-1 text-sm text-rose-800">Review the dated expected-cash source and any actual physical seal damage before approving a resolution. Do not assume a shortage from old unsourced flags.</p></section>:null}
 </div>;
}
