-- XY catalog observations must not replace the verified cost of a received purchase.
-- The original XY observation stays in vms_product_mappings and catalog snapshots.
create or replace function public.snacky_preserve_received_purchase_cost_v1()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare
  v_cost numeric;
begin
  if new.cost_price_source is distinct from 'vms'
     or old.last_purchase_line_id is null then return new; end if;

  select coalesce(l.unit_cost_lyd,l.unit_cost) into v_cost
  from public.purchase_order_lines l
  join public.purchase_orders o on o.id=l.purchase_order_id
  where l.id=old.last_purchase_line_id
    and l.product_id=old.id and l.received_qty>0
    and o.status='received' and o.voided_at is null
    and coalesce(l.unit_cost_lyd,l.unit_cost)>0;

  if found then
    -- Explicit manual adjustments are also not overwritten by an XY observation.
    if old.cost_price_source='manual' then
      new.cost_price:=old.cost_price;
      new.current_cost_price_lyd:=old.current_cost_price_lyd;
      new.cost_price_source:=old.cost_price_source;
    else
      new.cost_price:=round(v_cost,2);
      new.current_cost_price_lyd:=v_cost;
      new.cost_price_source:='latest_purchase';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function public.snacky_preserve_received_purchase_cost_v1() from public,anon,authenticated,service_role;
create trigger snacky_preserve_received_purchase_cost_v1
before update of cost_price,current_cost_price_lyd,cost_price_source on public.products
for each row execute function public.snacky_preserve_received_purchase_cost_v1();

-- Repair only existing VMS-sourced costs when their purchase pointer identifies
-- the latest valid received receipt. Do not modify manual prices or old receipts.
with latest as (
  select distinct on (l.product_id) l.product_id,l.id,coalesce(l.unit_cost_lyd,l.unit_cost) unit_cost
  from public.purchase_order_lines l join public.purchase_orders o on o.id=l.purchase_order_id
  where o.status='received' and o.voided_at is null and l.received_qty>0
    and coalesce(l.unit_cost_lyd,l.unit_cost)>0
  order by l.product_id,o.order_date desc nulls last,o.received_at desc nulls last,
    o.created_at desc,l.line_position desc nulls last,l.id desc
)
update public.products p
set cost_price=round(l.unit_cost,2),current_cost_price_lyd=l.unit_cost,
  cost_price_source='latest_purchase',price_updated_at=now(),updated_at=now()
from latest l where p.id=l.product_id and p.active
  and p.cost_price_source='vms' and p.last_purchase_line_id=l.id;
