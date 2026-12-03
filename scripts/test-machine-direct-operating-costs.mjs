import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {classifyMachineOperatingExpense,summarizeDirectMachineExpenses,hasCompleteMachineProfitEvidence,recordedMachineContribution} from "../src/lib/machine-direct-operating-costs.ts";

const page=readFileSync("src/app/finance/growth-decisions/page.tsx","utf8");
const base={direction:"money_out",transaction_date:"2026-09-18",currency:"LYD",amount:50,
  final_bucket:"Maintenance",related_machine_id:"machine-a"};
test("only direct, dated LYD service costs get machine attribution",()=>{
 assert.equal(classifyMachineOperatingExpense(base),"machine_direct");
 assert.equal(classifyMachineOperatingExpense({...base,related_route_id:"route-1"}),"route_unallocated");
 assert.equal(classifyMachineOperatingExpense({...base,related_machine_id:null}),"unverified");
 assert.equal(classifyMachineOperatingExpense({...base,currency:"USD"}),"unverified");
 assert.equal(classifyMachineOperatingExpense({...base,amount:null}),"unverified");
});
test("exclude purchases, rent, salaries, transfers and revenue from service cost totals",()=>{
 for(const category of ["Rent","Product Restocking","Inventory Purchase","Salary","Owner Transfer","Revenue"]){
  assert.equal(classifyMachineOperatingExpense({...base,final_bucket:category}),"not_operating_cost");
 }
 assert.equal(classifyMachineOperatingExpense({...base,direction:"money_in"}),"not_operating_cost");
 assert.equal(classifyMachineOperatingExpense({...base,voided_at:"2026-10-01"}),"not_operating_cost");
});
test("direct expenses summarize only requested month; shared route cost stays unallocated",()=>{
 const data=summarizeDirectMachineExpenses([
  base,{...base,amount:20},{...base,related_route_id:"route-1",amount:35},
  {...base,amount:100,transaction_date:"2026-08-01"},
 ],"2026-09-01","2026-09-30");
 assert.equal(data.machineAmounts.get("machine-a"),70);
 assert.equal(data.unallocatedRouteAmount,35);
 assert.equal(data.unallocatedRouteCount,1);
});
test("existing growth page shows attribution separately, never guesses route allocation",()=>{
 assert.ok(page.includes("summarizeDirectMachineExpenses(ledgerRows, latestStart, latestEnd)"));
 assert.ok(page.includes("directRecordedServiceCost"));
 assert.ok(page.includes("Unallocated route operating expenses"));
 assert.ok(page.includes("product purchases are not deducted again"));
 assert.ok(page.includes("Unrecorded or unattributed costs are unknown"));
 assert.ok(page.includes('href="/finance/expenses"'));
});

test("completed routes do not invent machine transport cost allocations",()=>{
 assert.ok(page.includes('const completedRoutesResult = await supabase.from("routes")'));
 assert.ok(page.includes('.eq("status", "completed")'));
 assert.ok(page.includes('.gte("route_date", latestStart)'));
 assert.ok(page.includes('.lte("route_date", latestEnd)'));
 assert.ok(page.includes('linkedRouteExpenseCount'));
 assert.ok(page.includes('Route-cost allocation readiness'));
 assert.ok(page.includes('Per-machine transport cost cannot be reliably allocated'));
 assert.ok(page.includes('Shared route costs must not be divided equally by assumption'));
});

test("recorded contribution subtracts direct costs exactly once and keeps negative results",()=>{
 const input={profitAfterRent:200,recordedRent:500,directRecordedServiceCost:250};
 assert.deepEqual(recordedMachineContribution(input),{contribution:-50,breakEvenRentCeiling:450,lossEvenWithNoRent:false,rentReductionToBreakEven:50});
 assert.deepEqual(recordedMachineContribution({profitAfterRent:-700,recordedRent:500,directRecordedServiceCost:0}),{contribution:-700,breakEvenRentCeiling:0,lossEvenWithNoRent:true,rentReductionToBreakEven:500});
 assert.equal(recordedMachineContribution({...input,directRecordedServiceCost:null}),null);
 assert.equal(recordedMachineContribution({...input,profitAfterRent:null}),null);
 assert.equal(recordedMachineContribution({...input,directRecordedServiceCost:-1}),null);
 assert.equal(recordedMachineContribution({...input,recordedRent:0,directRecordedServiceCost:0}).contribution,200);
});

test("machine profit evidence is stricter than aggregate coverage and accepts real gross losses",()=>{
 const loss={revenue_amount:100,cogs_amount:125,gross_profit_amount:-25,missing_cost_sales_count:0,missing_cost_revenue_amount:0};
 assert.equal(hasCompleteMachineProfitEvidence(loss),true);
 assert.equal(hasCompleteMachineProfitEvidence({...loss,missing_cost_sales_count:1}),false);
 assert.equal(hasCompleteMachineProfitEvidence({...loss,gross_profit_amount:0}),false);
 assert.equal(hasCompleteMachineProfitEvidence({...loss,cogs_amount:null}),false);
 assert.equal(hasCompleteMachineProfitEvidence({...loss,missing_cost_revenue_amount:""}),false);
 assert.equal(hasCompleteMachineProfitEvidence(undefined),false);
});

test("growth page shows dated recorded contribution and never invents a rent offer",()=>{
 assert.ok(page.includes("money(reportedGrossProfit - missingCostRevenue)"));
 assert.ok(!page.includes("Math.max(0, reportedGrossProfit - missingCostRevenue)"));
 assert.ok(page.includes("hasCompleteMachineProfitEvidence(vmsRow)"));
 assert.ok(page.includes("manualMachineCostsReady"));
 assert.ok(page.includes("machineNameCounts.get(machineName)===1"));
 assert.ok(page.includes("ambiguousVmsNames.delete") || page.includes("vmsMachineByName.delete(key)"));
 assert.ok(page.includes("recordedMachineContribution(machine)"));
 assert.ok(page.includes("Contribution after rent and recorded direct costs"));
 assert.ok(page.includes("Break-even rent ceiling before shared costs"));
 assert.ok(page.includes("the ceiling is not a recommended rent offer"));
 assert.ok(page.includes("{latestStart} – {latestEnd}"));
});
