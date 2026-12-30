import { machineConnectionState } from './machine-connection-state.ts';
import type { MachineConnectionInput } from './machine-connection-state.ts';

type Issue = { id:string; issue_type:string; created_at:string; field_completed_at:string|null };
type Task = { issue_id:string; assigned_to:string|null };

export function machineContext(machine:MachineConnectionInput|null, issues:Issue[]|null,
  tasks:Task[]|null, now=new Date()) {
  return {
    connection:machine ? machineConnectionState(machine,now) : null,
    reports:issues?.slice(0,3).map(issue=>{
      const open=tasks?.filter(task=>task.issue_id===issue.id);
      const field=!open?'unknown':open.some(task=>task.assigned_to)?'assigned':
        open.length?'queue':issue.field_completed_at?'verify':'none';
      return {id:issue.id,category:issue.issue_type,created:issue.created_at,field};
    }) ?? null,
    more:(issues?.length??0)>3,
  };
}
