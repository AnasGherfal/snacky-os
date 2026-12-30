import { loadAllExactOwnerRows } from "./owner-closeout-pagination.ts";

// A short page or a moving count must never turn a reservation into free stock.
// Adapt the shared exact paging guard to the planner's existing error contract.
export async function routeEvidence<T extends {id:string}>(read:(first:number,last:number)=>PromiseLike<{data:T[]|null;count:number|null;error:unknown}>){
 try{return {data:await loadAllExactOwnerRows(read),error:null}}
 catch{return {data:null,error:"Incomplete route evidence"}}
}

export function reusablePreview(generated:string,stock:string|null,now:number,force=false){
 const age=now-Date.parse(generated),stockAge=now-Date.parse(stock??"");
 return !force&&age>=0&&age<3600000&&stockAge>=0&&stockAge<=7200000;
}
