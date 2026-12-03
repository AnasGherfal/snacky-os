-- Do not allow a picked product to be recorded as zero-filled when reliable
-- XY evidence from the same visit shows a stock increase on unchanged lanes.
-- A contradiction requires a corrected physical count, never an inferred fill.
create or replace function public.snacky_xy_zero_fill_conflicts_v1(
  p_stop_id uuid,
  p_fills jsonb,
  p_live_readback jsonb default null,
  p_as_of timestamptz default now()
) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $function$
declare
  v_stop record;
  v_before timestamptz;
  v_after timestamptz;
  v_conflicts jsonb;
begin
  select s.id, s.machine_id, s.arrived_at
    into v_stop from public.route_stops s where s.id=p_stop_id;
  if not found or v_stop.arrived_at is null
     or p_as_of < v_stop.arrived_at
     or p_as_of > v_stop.arrived_at + interval '24 hours'
     or jsonb_typeof(p_fills) is distinct from 'array'
  then return '[]'::jsonb; end if;

  -- Use only a bounded, pre-arrival XY capture, not the night route plan.
  select max(v.captured_at) into v_before
  from public.vms_stock_snapshots v
  where v.machine_id=v_stop.machine_id and v.source_provider='xy'
    and v.import_row_status='imported'
    and v.captured_at <= v_stop.arrived_at
    and v.captured_at >= v_stop.arrived_at - interval '18 hours';
  if v_before is null then return '[]'::jsonb; end if;

  if p_live_readback is null then
    select max(v.captured_at) into v_after
    from public.vms_stock_snapshots v
    where v.machine_id=v_stop.machine_id and v.source_provider='xy'
      and v.import_row_status='imported'
      and v.captured_at > v_stop.arrived_at and v.captured_at <= p_as_of;
    if v_after is null then return '[]'::jsonb; end if;
  else
    if jsonb_typeof(p_live_readback) is distinct from 'array'
       or jsonb_array_length(p_live_readback)=0
    then return '[]'::jsonb; end if;
    v_after:=p_as_of;
  end if;

  -- Never attribute a change to one visit if another visit shares the window.
  if exists(
    select 1 from public.route_stops s
    where s.machine_id=v_stop.machine_id and s.id<>p_stop_id
      and (s.arrived_at between v_before and v_after
        or s.completed_at between v_before and v_after)
  ) then return '[]'::jsonb; end if;
  if exists(
    select 1 from public.xy_stop_quantity_syncs q
    where q.machine_id=v_stop.machine_id and q.route_stop_id<>p_stop_id
      and q.verified_at between v_before and v_after
  ) then return '[]'::jsonb; end if;

  with picked as (
    select i.product_id,sum(coalesce(i.picked_quantity,0)) as quantity
    from public.route_stop_items i where i.route_stop_id=p_stop_id
    group by i.product_id having sum(coalesce(i.picked_quantity,0))>0
  ), reported as (
    select x.product_id,sum(x.quantity) as quantity
    from jsonb_to_recordset(p_fills) as x(product_id uuid,quantity integer)
    group by x.product_id
  ), before_lanes as (
    select lpad(v.slot_code,3,'0') as slot_code,v.product_id,v.vms_product_id as vendor_id,v.current_qty as qty
    from public.vms_stock_snapshots v
    where v.machine_id=v_stop.machine_id and v.source_provider='xy'
      and v.import_row_status='imported' and v.captured_at=v_before
      and v.product_id is not null and nullif(v.vms_product_id,'') is not null
      and v.current_qty between 0 and v.capacity
      and v.capacity between 1 and 254
  ), after_lanes as (
    select lpad(v.slot_code,3,'0') as slot_code,v.vms_product_id as vendor_id,v.current_qty as qty
    from public.vms_stock_snapshots v
    where p_live_readback is null and v.machine_id=v_stop.machine_id
      and v.source_provider='xy' and v.import_row_status='imported' and v.captured_at=v_after
      and nullif(v.vms_product_id,'') is not null
      and v.current_qty between 0 and v.capacity and v.capacity between 1 and 254
    union all
    select lpad(x."slotCode",3,'0'),x."vmsProductId",x."currentQty"
    from jsonb_to_recordset(coalesce(p_live_readback,'[]'::jsonb))
      as x("slotCode" text,"vmsProductId" text,"currentQty" integer,capacity integer)
    where p_live_readback is not null and nullif(x."vmsProductId",'') is not null
      and x."currentQty" between 0 and x.capacity and x.capacity between 1 and 254
  ), stable_vendor as (
    -- Require every lane carrying this vendor product to be unchanged in both
    -- captures. Relabels, swaps, and missing lanes are not reliable evidence.
    select b.product_id,b.vendor_id,sum(b.qty) as before_qty,sum(a.qty) as after_qty
    from before_lanes b join after_lanes a using(slot_code,vendor_id)
    group by b.product_id,b.vendor_id
    having count(*)=count(distinct b.slot_code)
      and count(*)=(select count(*) from before_lanes q where q.vendor_id=b.vendor_id)
      and count(*)=(select count(*) from after_lanes q where q.vendor_id=b.vendor_id)
  ), stable_products as (
    select s.product_id,sum(s.before_qty) as before_qty,sum(s.after_qty) as after_qty
    from stable_vendor s group by s.product_id
    having count(*)=(select count(distinct b.vendor_id) from before_lanes b where b.product_id=s.product_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'product_id',p.product_id,'product_name',prod.name,'picked_quantity',p.quantity,
      'reported_fill',coalesce(r.quantity,0),'xy_before',s.before_qty,
      'xy_after',s.after_qty,'observed_increase',s.after_qty-s.before_qty,
      'baseline_at',v_before,'readback_at',v_after
    ) order by s.after_qty-s.before_qty desc),'[]'::jsonb)
    into v_conflicts
  from picked p join stable_products s on s.product_id=p.product_id
  join public.products prod on prod.id=p.product_id
  left join reported r on r.product_id=p.product_id
  where coalesce(r.quantity,0)=0 and s.after_qty>s.before_qty;
  return v_conflicts;
end;
$function$;
revoke all on function public.snacky_xy_zero_fill_conflicts_v1(uuid,jsonb,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.snacky_xy_zero_fill_conflicts_v1(uuid,jsonb,jsonb,timestamptz) to service_role;

-- The receipt payload is written in the same transaction as inventory
-- movements. Reject before that transaction commits, so a conflicting
-- submission cannot become an immutable zero-fill receipt.
create or replace function public.snacky_guard_xy_zero_fill_receipt_v1()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_fills jsonb;
  v_conflicts jsonb;
begin
  if new.result_payload is null then return new; end if;
  if tg_op='UPDATE' and old.result_payload is not null then return new; end if;
  if jsonb_typeof(new.result_payload->'products') is distinct from 'array'
  then return new; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'product_id',x->>'product_id','quantity',coalesce((x->>'requested_fill_quantity')::integer,0)
  )),'[]'::jsonb) into v_fills
  from jsonb_array_elements(new.result_payload->'products') x;
  v_conflicts:=public.snacky_xy_zero_fill_conflicts_v1(new.route_stop_id,v_fills,null,new.committed_at);
  if jsonb_array_length(v_conflicts)>0 then
    raise exception 'XY shows increased stock for products recorded as zero-filled. Recheck actual refill quantities before completing this stop; do not return them to storage unless physically returned.'
      using errcode='23514',detail=v_conflicts::text;
  end if;
  return new;
end;
$function$;
revoke all on function public.snacky_guard_xy_zero_fill_receipt_v1() from public,anon,authenticated,service_role;
drop trigger if exists snacky_guard_xy_zero_fill_receipt_v1 on public.route_stop_inventory_commits;
create trigger snacky_guard_xy_zero_fill_receipt_v1
before insert or update of result_payload on public.route_stop_inventory_commits
for each row execute function public.snacky_guard_xy_zero_fill_receipt_v1();

notify pgrst, 'reload schema';
