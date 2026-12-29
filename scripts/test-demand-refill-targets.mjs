import assert from "node:assert/strict";
import test from "node:test";
import { demandRefillTargets, historicalProductRates } from "../src/lib/demand-refill-targets.ts";

test("does not repeat product demand across duplicate lanes",()=>{
 const lanes=[{key:"001",current:3,capacity:10},{key:"002",current:3,capacity:10},{key:"003",current:4,capacity:10}];
 const plan=demandRefillTargets(lanes,5,1);
 assert.equal(plan.target,13);
 assert.equal(plan.budget,3);
 assert.equal([...plan.take.values()].reduce((a,b)=>a+b,0),3);
});
test("keeps fast seller topped up when forecast exceeds total capacity",()=>{
 const plan=demandRefillTargets([{key:"001",current:2,capacity:10},{key:"002",current:5,capacity:10}],12,1);
 assert.equal(plan.target,20);
 assert.equal(plan.budget,13);
 assert.deepEqual([...plan.take.values()],[8,5]);
});
test("does not replenish sufficient slow stock or remove excess",()=>{
 const plan=demandRefillTargets([{key:"001",current:8,capacity:10}],1,1);
 assert.equal(plan.budget,0);
 assert.equal(plan.take.get("001"),0);
});
test("keeps a minimum unit in each empty lane without multiplying target",()=>{
 const plan=demandRefillTargets([{key:"001",current:0,capacity:8},{key:"002",current:0,capacity:8},{key:"003",current:7,capacity:8}],1,1);
 assert.equal(plan.budget,2);
 assert.deepEqual([...plan.take.values()],[1,1,0]);
});
test("missing or unproven demand falls back to capacity, not zero",()=>{
 const lanes=[{key:"001",current:2,capacity:10}];
 for(const rate of [undefined,0,NaN])assert.equal(demandRefillTargets(lanes,rate,1).budget,8);
});
test("weights monthly demand, ignores short history and never treats absent history as zero",()=>{
 const rows=[{machineId:"m",productId:"a",month:"2026-12-01",days:20,units:200,profit:100},{machineId:"m",productId:"a",month:"2026-11-01",days:30,units:600,profit:100},{machineId:"m",productId:"new",month:"2026-12-01",days:5,units:10,profit:5},{machineId:"m",productId:"only",month:"2026-12-01",days:20,units:40,profit:10}];
 const rates=historicalProductRates(rows,"2026-12-01");
 assert.equal(rates.get("m:a"),14);
 assert.equal(rates.get("m:only"),2);
 assert.equal(rates.has("m:new"),false);
});
test("quantities never exceed each lane capacity or full refill need",()=>{
 for(let rate of [0.1,1,5,10,100,undefined]){
  const lanes=[{key:"01",current:0,capacity:3},{key:"02",current:7,capacity:10},{key:"03",current:11,capacity:10}];
  const plan=demandRefillTargets(lanes,rate,3);
  assert.ok(plan.budget<=plan.fullNeed);
  assert.equal([...plan.take.values()].reduce((a,b)=>a+b,0),plan.budget);
  for(const l of lanes)assert.ok(plan.take.get(l.key)<=Math.max(0,l.capacity-l.current));
 }
});
