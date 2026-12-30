// Historical commercial signals for preview ranking. Estimates use imported
// monthly product reports, not guaranteed future sales or actual lost profit.
import { getSupabaseAdminClient } from "@/lib/supabase-server";

export type Demand = {machineId:string; productId:string; month:string; days:number; units:number; profit:number};
type Stock = {machineId:string; productId:string; units:number};
export type VisitStock=Stock&{capacity:number;capturedAt:string;consumerFamily?:string|null};
export type VisitSignal=CommercialSignal&{expectedShortfallUnits:number;hasDemandEvidence:boolean;stockPercent:number;snapshotAt:string;shortfallByProduct:Record<string,number>;rawSkuShortfallUnits:number;rawSkuProfitAtRisk:number;substitutionRecoveryUnits:number;forecastSkus:ForecastSku[]};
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

// Consumer choice is separate from physical vending-lane compatibility.
// Restrict the initial family model to closely comparable flavors; no blanket
// "snacks" or "drinks" grouping, since those catalog categories can be wrong.
export function consumerFlavorFamily(name:string):string|null{
  const n=name.trim().toLowerCase();
  if(/^doritos\s+(cool ranc(?:h)?|green hot|red hot|nacho|bbq|chicken|ketchup jalapeno)$/.test(n))return "doritos-standard-flavors";
  if(/^spuds\s+(cheese twist|hot sriracha|lime fusion|prime ribs|worcester sauce)(?:\s+25g)?$/.test(n))return "spuds-standard-flavors";
  return null;
}
export type ForecastSku={pid:string;family:string|null;demand:number;stock:number;margin:number};
type ForecastLoss={units:number;profit:number;byProduct:Record<string,number>};
// Estimate demand substitution conservatively, not as confirmed customer
// behavior. At most half the unavailable units can switch to another flavor.
// Reserve each alternative's own expected demand and consume spare only once.
export function flavorAdjustedLoss(skus:ForecastSku[],recoveryFraction=0.5):ForecastLoss{
  const fraction=Math.max(0,Math.min(1,recoveryFraction));
  const spare=skus.map(s=>({...s,remaining:Math.max(0,s.stock-s.demand)})).filter(s=>s.family&&s.remaining>0).sort((a,b)=>b.margin-a.margin||a.pid.localeCompare(b.pid));
  const out:ForecastLoss={units:0,profit:0,byProduct:{}};
  const shortages=skus.map(s=>({...s,missing:Math.max(0,s.demand-s.stock)})).filter(s=>s.missing>0).sort((a,b)=>b.margin-a.margin||a.pid.localeCompare(b.pid));
  for(const s of shortages){
    let recovered=0,profitRecovered=0;
    if(s.family)for(const alt of spare){
      if(alt.family!==s.family||alt.pid===s.pid)continue;
      const used=Math.min(alt.remaining,Math.max(0,s.missing*fraction-recovered));
      if(used<=0)continue;
      alt.remaining-=used;recovered+=used;profitRecovered+=used*Math.min(s.margin,alt.margin);
    }
    out.units+=s.missing-recovered;
    out.profit+=Math.max(0,s.missing*s.margin-profitRecovered);
    out.byProduct[s.pid]=s.missing-recovered;
  }
  return out;
}

// Re-score actual pickup instead of treating any small top-up as a prevented shortage.
// Unknown demand for a new SKU does not invent recovery; deduct returned old stock.
export function estimatePickupBenefit(skus:ForecastSku[],items:Array<{productId:string;quantity:number;slotAllocations?:Array<{substituted:boolean;from_product_id:string;return_current_qty:number}>}>){
  const delta=new Map<string,number>();
  for(const item of items){
    if(!Number.isFinite(item.quantity)||item.quantity<=0)continue;
    delta.set(item.productId,(delta.get(item.productId)??0)+item.quantity);
    for(const a of item.slotAllocations??[])if(a.substituted&&Number.isFinite(a.return_current_qty)&&a.return_current_qty>0){
      delta.set(a.from_product_id,(delta.get(a.from_product_id)??0)-a.return_current_qty);
    }
  }
  const before=flavorAdjustedLoss(skus);
  const after=flavorAdjustedLoss(skus.map(s=>({...s,stock:Math.max(0,s.stock+(delta.get(s.pid)??0))})));
  return {recoveredUnits:Math.max(0,before.units-after.units),protectedProfit:Math.max(0,before.profit-after.profit),remainingRisk:after.profit};
}

// Forecast individual demand, then estimate net losses after comparable flavor
// substitution. Risk is not a guaranteed financial loss or proof of a sale.
// Normalize two report months per product, so a SKU sold in only one month
// does not lose 40% or 60% of its measured selling rate.
export function buildVisitSignals(demand:Demand[],stock:VisitStock[],currentMonth:string,horizons:Map<string,number>):Map<string,VisitSignal>{
  const byMachine=new Map<string,{units:number;capacity:number;snapshotAt:string}>();
  const byStock=new Map<string,number>();
  const families=new Map<string,string|null>();
  const forecastByMachine=new Map<string,ForecastSku[]>();
  for(const r of stock){
    if(!Number.isFinite(r.units)||!Number.isFinite(r.capacity)||r.capacity<=0||r.units<0||r.units>r.capacity)continue;
    const s=byMachine.get(r.machineId)??{units:0,capacity:0,snapshotAt:r.capturedAt};
    s.units+=r.units;s.capacity+=r.capacity;if(r.capturedAt<s.snapshotAt)s.snapshotAt=r.capturedAt;byMachine.set(r.machineId,s);
    const key=r.machineId+":"+r.productId;byStock.set(key,(byStock.get(key)??0)+r.units);
    families.set(key,r.consumerFamily??null);
  }
  const monthly=new Map<string,Map<string,{units:number;profit:number;days:number;machineId:string;productId:string}>>();
  for(const r of demand){
    if(r.days<14||r.days>31||!Number.isFinite(r.units)||r.units<0||!Number.isFinite(r.profit))continue;
    const key=r.machineId+":"+r.productId, months=monthly.get(key)??new Map();
    const m=months.get(r.month)??{units:0,profit:0,days:r.days,machineId:r.machineId,productId:r.productId};
    m.units+=r.units;m.profit+=Math.max(0,r.profit);months.set(r.month,m);monthly.set(key,months);
  }
  const out=new Map<string,VisitSignal>();
  for(const [id,s] of byMachine)out.set(id,{dailyUnits:0,dailyGrossProfit:0,grossProfitAtRisk:0,expectedShortfallUnits:0,hasDemandEvidence:false,stockPercent:100*s.units/s.capacity,snapshotAt:s.snapshotAt,shortfallByProduct:{},rawSkuShortfallUnits:0,rawSkuProfitAtRisk:0,substitutionRecoveryUnits:0,forecastSkus:[]});
  for(const [key,months] of monthly){
    let units=0,profit=0,weights=0,mid="",pid="";
    for(const [month,m] of months){const w=month===currentMonth?.6:.4;units+=w*m.units/m.days;profit+=w*m.profit/m.days;weights+=w;mid=m.machineId;pid=m.productId;}
    if(!weights)continue;
    const row=out.get(mid),qty=byStock.get(key);
    if(!row||qty===undefined)continue; // Never infer absence of an SKU from missing mappings.
    units/=weights;profit/=weights;if(units<=0)continue;
    row.hasDemandEvidence=true;row.dailyUnits+=units;row.dailyGrossProfit+=profit;
    const shortage=Math.max(0,units*(horizons.get(mid)??1.25)-qty);
    row.rawSkuShortfallUnits+=shortage;
    row.rawSkuProfitAtRisk+=shortage*profit/units;
    const skuList=forecastByMachine.get(mid)??[];
    skuList.push({pid,family:families.get(key)??null,demand:units*(horizons.get(mid)??1.25),stock:qty,margin:profit/units});
    forecastByMachine.set(mid,skuList);
  }
  for(const [mid,skus] of forecastByMachine){
    const row=out.get(mid);
    if(!row)continue;
    const adjusted=flavorAdjustedLoss(skus);
    row.forecastSkus=skus;
    row.expectedShortfallUnits=adjusted.units;
    row.grossProfitAtRisk=adjusted.profit;
    row.shortfallByProduct=adjusted.byProduct;
    row.substitutionRecoveryUnits=Math.max(0,row.rawSkuShortfallUnits-adjusted.units);
  }
  return out;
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

// Read all active locations, not just queue entries. Fresh XY stock can reveal
// a fast seller at a site that the aggregate refill forecast calls healthy.
export async function loadVisitSignals(machineIds:string[],today:string,now:Date,horizons:Map<string,number>):Promise<Map<string,VisitSignal>>{
  const db=getSupabaseAdminClient();
  if(!db||!machineIds.length)return new Map();
  const {demand,currentMonth}=await loadHistoricalProductDemand(machineIds,today);
  const stock:VisitStock[]=[];
  const hidden=new Set<string>(), active=new Set<string>();
  const consumerFamilies=new Map<string,string|null>();
  for(let offset=0;;offset+=500){
    const page=await db.from("xy_hidden_machine_selections").select("machine_id,slot_code").in("machine_id",machineIds).order("machine_id").order("slot_code").range(offset,offset+499);
    if(page.error)throw page.error;
    for(const r of page.data??[])hidden.add(String(r.machine_id)+":"+String(r.slot_code));
    if((page.data??[]).length<500)break;
  }
  for(let offset=0;;offset+=500){
    const page=await db.from("products").select("id,name").eq("active",true).order("id").range(offset,offset+499);
    if(page.error)throw page.error;
    for(const r of page.data??[]){active.add(String(r.id));consumerFamilies.set(String(r.id),consumerFlavorFamily(String(r.name??"")));}
    if((page.data??[]).length<500)break;
  }
  const seen=new Set<string>();
  for(let offset=0;;offset+=500){
    const page=await db.from("latest_vms_stock_by_slot").select("id,machine_id,slot_code,product_id,current_qty,capacity,captured_at")
      .eq("source_provider","xy").in("machine_id",machineIds).gte("captured_at",new Date(now.getTime()-7200000).toISOString()).lte("captured_at",new Date(now.getTime()+60000).toISOString()).order("captured_at",{ascending:false}).order("id").range(offset,offset+499);
    if(page.error)throw page.error;
    for(const r of page.data??[]){
      const key=String(r.machine_id)+":"+String(r.slot_code);
      if(seen.has(key)||hidden.has(key)||!r.machine_id||!r.product_id||!active.has(String(r.product_id))||r.current_qty==null||r.capacity==null||!r.captured_at)continue;
      seen.add(key);stock.push({machineId:String(r.machine_id),productId:String(r.product_id),units:Number(r.current_qty),capacity:Number(r.capacity),capturedAt:String(r.captured_at),consumerFamily:consumerFamilies.get(String(r.product_id))??null});
    }
    if((page.data??[]).length<500)break;
  }
  return buildVisitSignals(demand,stock,currentMonth,horizons);
}
