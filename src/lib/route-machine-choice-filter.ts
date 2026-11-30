/** Route machine search is presentation-only: never modifies assignments, allocations,
 * the existing selection order, or the canonical route creation payload. */
export function filterRouteMachineChoices<T extends {id:string;name:string;machine_code:string;machine_display_name?:string|null;location_name?:string|null}>(machines:readonly T[],query:string,selectedOnly:boolean,selectedIds:readonly string[]):T[]{
 const normalize=(value:string)=>value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g,"").replace(/[أإآ]/g,"ا");
 const terms=normalize(query).trim().split(/\s+/).filter(Boolean);
 const selected=new Set(selectedIds);
 return machines.filter(machine=>{
  if(selectedOnly&&!selected.has(machine.id))return false;
  const text=normalize([machine.name,machine.machine_code,machine.machine_display_name,machine.location_name].filter(Boolean).join(" "));
  return terms.every(term=>text.includes(term));
 });
}
