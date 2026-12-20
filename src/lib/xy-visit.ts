type Event={slot_code:string;created_at:string;status:string;last_error:string|null};
type Label=Event & {id:string;target_stock_qty:number;target_product_id:string;target_vms_product_id:string;target_price_lyd:number;final_qty:number|null};
type Count=Event & {product_request_id:string|null;target_qty:number;update_stock:boolean;target_price_lyd:number|null};
type Product={id:string;name:string;current_selling_price_lyd:number|null};
export type VisitStatus={labels:Label[];counts:Count[];products:Product[]};

// API sends newest first. A prior stop edit cannot mask a later replacement.
export function visitLanes({labels,counts,products}:VisitStatus) {
  return Array.from(new Set([...labels,...counts].map(row=>row.slot_code))).flatMap(code=>{
    const label=labels.find(r=>r.slot_code===code && r.status!=="cancelled");
    const count=counts.find(r=>r.slot_code===code && r.status!=="cancelled" &&
      (!label || r.product_request_id===label.id || (!r.product_request_id && Date.parse(r.created_at)>=Date.parse(label.created_at))));
    const events=[label,count].filter((e):e is Label|Count=>!!e);
    if(!events.length)return [];
    const product=products.find(p=>p.id===label?.target_product_id);
    const state=events.some(e=>e.status==="conflict")?"conflict":
      events.every(e=>e.status==="verified")?"verified":
      events.some(e=>e.last_error==="offline")?"offline":"pending";
    return [{code,state,version:events.map(e=>e.created_at).join("/"),parent:label?.status==="pending"?label:undefined,
      requested:{productName:product?.name,productId:product?.id,catalog:product?.current_selling_price_lyd??undefined,
        finalQty:count?.update_stock?count.target_qty:label?.final_qty??undefined,
        priceLyd:count?.target_price_lyd??label?.target_price_lyd??undefined}}];
  });
}
