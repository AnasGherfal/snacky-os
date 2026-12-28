// Historical commercial signals for preview ranking. Estimates use imported
// monthly product reports, not guaranteed future sales or actual lost profit.
import { getSupabaseAdminClient } from "@/lib/supabase-server";

type Demand = {machineId:string; productId:string; month:string; days:number; units:number; profit:number};
type Stock = {machineId:string; productId:string; units:number};
export type CommercialSignal = {dailyUnits:number;dailyGrossProfit:number;grossProfitAtRisk:number};

export function buildCommercialSignals(demand: Demand[], stock: Stock[], currentMonth: string): Map<string,CommercialSignal> {
  const positive = (n:number)=>Number.isFinite(n)?Math.max(0,n):0;
  const byStock = new Map<string,number>();
  for(const row of stock){
    const key=`${row.machineId}:${row.productId}`;
    byStock.set(key,(byStock.get(key)??0)+positive(row.units));
  }
  const months = new Map<string,Set<string>>();
  for(const row of demand){
    if(!Number.isFinite(row.days)||row.days<=0) continue;
    const set=months.get(row.machineId)??new Set<string>();
    set.add(row.month);months.set(row.machineId,set);
  }
  const products=new Map<string,{machineId:string;units:number;profit:number}>();
  for(const row of demand){
    if(!Number.isFinite(row.days)||row.days<=0) continue;
    const weight=months.get(row.machineId)?.size===1?1:row.month===currentMonth?0.6:0.4;
    const key=`${row.machineId}:${row.productId}`;
    const p=products.get(key)??{machineId:row.machineId,units:0,profit:0};
    p.units+=positive(row.units)*weight/row.days;
    p.profit+=positive(row.profit)*weight/row.days;
    products.set(key,p);
  }
  const result=new Map<string,CommercialSignal>();
  for(const [key,p] of products){
    const s=result.get(p.machineId)??{dailyUnits:0,dailyGrossProfit:0,grossProfitAtRisk:0};
    s.dailyUnits+=p.units;s.dailyGrossProfit+=p.profit;
    const qty=byStock.get(key);
    // Absent/unmapped stock is unknown, not a confirmed stockout.
    if(qty!==undefined&&p.units>0)s.grossProfitAtRisk+=Math.max(0,p.units*2-qty)*p.profit/p.units;
    result.set(p.machineId,s);
  }
  return result;
}

export async function loadCommercialSignals(machineIds:string[],today:string,now:Date):Promise<Map<string,CommercialSignal>>{
  const db=getSupabaseAdminClient();
  if(!db||!machineIds.length)return new Map();
  const {demand,currentMonth}=await loadHistoricalProductDemand(machineIds,today);
  const stock:Stock[]=[];
  for(let offset=0;;offset+=500){
    const page=await db.from("latest_vms_stock_by_slot").select("id,machine_id,product_id,current_qty")
      .eq("source_provider","xy").in("machine_id",machineIds).gte("captured_at",new Date(now.getTime()-7200000).toISOString()).order("id").range(offset,offset+499);
    if(page.error)throw page.error;
    for(const r of page.data??[])if(r.machine_id&&r.product_id&&r.current_qty!=null)stock.push({machineId:String(r.machine_id),productId:String(r.product_id),units:Number(r.current_qty)});
    if((page.data??[]).length<500)break;
  }
  return buildCommercialSignals(demand,stock,currentMonth);
}


// Shared report reader: machine priority and per-SKU pickup use the same source.
export async function loadHistoricalProductDemand(machineIds:string[],today:string):Promise<{demand:Demand[];currentMonth:string}>{
  const db=getSupabaseAdminClient();
  const fallbackMonth=today.slice(0,7)+"-01";
  if(!db||!machineIds.length)return {demand:[],currentMonth:fallbackMonth};
  const currentMonth=today.slice(0,7)+"-01";
  const previousMonth=new Date(Date.parse(currentMonth+"T00:00:00Z")-86400000).toISOString().slice(0,7)+"-01";
  const reports=await db.from("vms_import_batches").select("id,report_start_date,report_end_date,imported_at")
    .eq("is_active",true).eq("report_type","monthly_product_profit")
    .in("report_start_date",[currentMonth,previousMonth]).lte("report_end_date",today)
    .order("report_end_date",{ascending:false}).order("imported_at",{ascending:false});
  if(reports.error)throw reports.error;
  // One report per month; cumulative imports must never be added together.
  const selected=new Map<string,{id:string;days:number}>();
  for(const r of reports.data??[]){
    const month=String(r.report_start_date);
    const days=Math.round((Date.parse(String(r.report_end_date))-Date.parse(month))/86400000)+1;
    if(!selected.has(month)&&days>0&&days<=31)selected.set(month,{id:String(r.id),days});
  }
  const demand:Demand[]=[];
  for(const [month,report] of selected){
    for(let offset=0;;offset+=500){
      const page=await db.from("vms_monthly_product_profit").select("id,internal_machine_id,internal_product_id,total_transaction_count,profit_amount")
        .eq("import_batch_id",report.id).in("internal_machine_id",machineIds).order("id").range(offset,offset+499);
      if(page.error)throw page.error;
      for(const r of page.data??[])if(r.internal_machine_id&&r.internal_product_id)demand.push({machineId:String(r.internal_machine_id),productId:String(r.internal_product_id),month,days:report.days,units:Number(r.total_transaction_count??0),profit:Number(r.profit_amount??0)});
      if((page.data??[]).length<500)break;
    }
  }
  return {demand,currentMonth};
}
