/** XY status is a timestamped report, not proof that a machine is online now.
 * The scheduler normally refreshes at ten-minute intervals; three intervals
 * without a status report trigger a stale badge, not an offline assertion.
 */
export const XY_STATUS_STALE_MS=30*60*1000;
export type MachineConnectionInput={vms_machine_id?:string|null;vms_online_status?:string|number|null;last_vms_status_at?:string|null;vms_last_synced_at?:string|null};
export type MachineConnectionState="unlinked"|"never_reported"|"stale"|"unknown"|"online"|"offline";
export function machineConnectionState(machine:MachineConnectionInput,now=new Date()):{state:MachineConnectionState;reportedAt:string|null}{
 if(!String(machine.vms_machine_id??"").trim())return {state:"unlinked",reportedAt:null};
 const at=machine.last_vms_status_at??null;
 if(!at||!Number.isFinite(Date.parse(at)))return {state:"never_reported",reportedAt:null};
 const age=now.getTime()-Date.parse(at);
 if(age< -60000)return {state:"unknown",reportedAt:at};
 if(age>=XY_STATUS_STALE_MS)return {state:"stale",reportedAt:at};
 const status=String(machine.vms_online_status??"").trim();
 return {state:status==="1"?"online":status==="0"?"offline":"unknown",reportedAt:at};
}
export function machineConnectionLabel(state:MachineConnectionState,ar:boolean){
 const labels:Record<MachineConnectionState,[string,string,string]>={
  unlinked:["Not linked to XY","غير مرتبطة بـ XY","not_connected"],
  never_reported:["No XY status report","لا يوجد تقرير حالة XY","needs_review"],
  stale:["XY status outdated","حالة XY قديمة","needs_review"],
  unknown:["XY status unknown","حالة XY غير مؤكدة","needs_review"],
  online:["XY reported online","XY أبلغت بالاتصال","active"],
  offline:["XY reported offline","XY أبلغت بانقطاع الاتصال","offline"]
 };
 const [en,arabic,status]=labels[state];return {label:ar?arabic:en,status};
}
