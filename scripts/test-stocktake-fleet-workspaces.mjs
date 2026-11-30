import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {physicalCountFromParts,filterStocktakeLines,validateStocktakeCommand} from "../src/lib/storage-stocktake.ts";
import {machineConnectionState,machineConnectionLabel,XY_STATUS_STALE_MS} from "../src/lib/machine-connection-state.ts";

test("physical count distinguishes an explicit zero from untouched or cleared fields",()=>{
 assert.equal(physicalCountFromParts("","",12),null);
 assert.equal(physicalCountFromParts("0","",12),0);
 assert.equal(physicalCountFromParts("","0",12),0);
 assert.equal(physicalCountFromParts("2","3",12),27);
 assert.equal(physicalCountFromParts("","7",12),7);
 for(const parts of [["-1","0",12],["1.5","0",12],["1","12",12],["1","1",0],["999999999999999","0",12],["1e2","0",12]])assert.equal(physicalCountFromParts(...parts),null);
});
test("stocktake save rejects null, blank and non-integer values at the command boundary",()=>{
 const id="11111111-1111-4111-8111-111111111111";
 const cmd=n=>({request_id:id,assignment_id:id,action:"save",revision:1,payload:{counts:[{product_id:id,counted_qty:n}]}});
 for(const n of [null,"",false,"0",-1,0.5,2147483648])assert.throws(()=>validateStocktakeCommand(cmd(n)),/invalid/);
 assert.equal(validateStocktakeCommand(cmd(0)).payload.counts[0].counted_qty,0);
});
test("view filters do not remove counted lines from the actual stocktake",()=>{
 const lines=[{product_id:"a",name:"دُوريتوس أحمر",sku:"D01",category:"Chips",counted_qty:null},{product_id:"b",name:"Water",sku:"W01",category:"Drinks",counted_qty:0},{product_id:"c",name:"Milka",sku:"M01",category:"Chocolate",counted_qty:8}];
 const dirty={c:true};
 assert.deepEqual(filterStocktakeLines(lines,"دوريتوس احمر", "all",dirty).map(x=>x.product_id),["a"]);
 assert.deepEqual(filterStocktakeLines(lines,"", "remaining",dirty).map(x=>x.product_id),["a","c"]);
 assert.deepEqual(filterStocktakeLines(lines,"", "unsaved",dirty).map(x=>x.product_id),["c"]);
 assert.equal(lines.length,3);assert.equal(lines[1].counted_qty,0);
});
test("XY status requires its own recent status timestamp, not a stock synchronization timestamp",()=>{
 const now=new Date("2026-11-30T14:00:00Z");
 const base={vms_machine_id:"2509000371",vms_online_status:"1",last_vms_status_at:"2026-11-30T13:50:00Z"};
 assert.equal(machineConnectionState(base,now).state,"online");
 assert.equal(machineConnectionState({...base,vms_online_status:"0"},now).state,"offline");
 assert.equal(machineConnectionState({...base,vms_online_status:null},now).state,"unknown");
 assert.equal(machineConnectionState({...base,last_vms_status_at:new Date(now.getTime()-XY_STATUS_STALE_MS).toISOString()},now).state,"stale");
 assert.equal(machineConnectionState({...base,last_vms_status_at:null,vms_last_synced_at:now.toISOString()},now).state,"never_reported");
 assert.equal(machineConnectionState({...base,vms_machine_id:null},now).state,"unlinked");
 assert.equal(machineConnectionState({...base,last_vms_status_at:"2026-11-30T15:00:00Z"},now).state,"unknown");
 assert.match(machineConnectionLabel("stale",false).label,/outdated/);
});
test("storage filters are presentation only, saves include dirty lines regardless of view",()=>{
 const page=fs.readFileSync("src/components/StorageStocktakeWorkspace.tsx","utf8");
 assert.match(page,/const counts=lines\.filter\(line=>dirty\[line\.product_id\]\)/);
 assert.match(page,/visibleLines\.map\(line=>/);
 assert.match(page,/disabled=\{disabled\|\|dirtyCount>0\} add=/);
 assert.match(page,/physicalCountFromParts\(draft\.cases,draft\.loose,line\.case_quantity\)/);
 assert.match(page,/const incomplete=lines\.some\(line=>line\.counted_qty===null\)\|\|Object\.keys\(dirty\)\.length>0/);
 assert.match(page,/stocktakeReceiptMatches\(saved,result\)/);
 assert.match(page,/sourceStale/);
});
test("fleet filtering occurs before pagination and machine cash only uses verified comparison evidence",()=>{
 const fleet=fs.readFileSync("src/app/machines/page.tsx","utf8"),detail=fs.readFileSync("src/app/machines/[id]/page.tsx","utf8"),maintenance=fs.readFileSync("src/app/machines/maintenance/page.tsx","utf8"),status=fs.readFileSync("src/app/machines/status/page.tsx","utf8");
 assert.ok(fleet.indexOf('query.eq("status",status)')<fleet.indexOf("query.range(from, to)"));
 assert.match(fleet,/machineConnectionState\(m,now\)/);
 assert.match(detail,/canSeeMoney \? loadMachineCashHistory\(authClient, id\)/);
 assert.match(detail,/verifiedCashExpectation\(row\)/);
 assert.match(detail,/amount belongs to the whole batch/);
 assert.match(maintenance,/query\.not\("status","in","\(resolved,closed\)"\)/);
 assert.match(maintenance,/\.is\("archived_at",null\)/);
 assert.match(status,/statusCountsResults\[index\]\?\.error \? null/);
});
