-- A product edit owns the lane until readback. Explicit counts are a second
-- step, committed with the label but never published against the old SKU.
alter table public.xy_pending_slot_changes
 add column final_qty integer,
 add column observed_capacity integer,
 add column observed_price numeric,
 add constraint xy_final_within_capacity check (final_qty is null or
   (observed_capacity is not null and final_qty between 0 and observed_capacity and not smart_route_swap));
alter table public.xy_stop_quantity_syncs
 add column product_request_id uuid references public.xy_pending_slot_changes(id),
 add column dispatch_started_at timestamptz,
 add column edit_token uuid;

create function public.xy_reserve_visit_lane() returns trigger language plpgsql set search_path='' as $$
declare parent public.xy_pending_slot_changes;
begin
 perform pg_advisory_xact_lock(hashtextextended(new.machine_id::text || ':' || new.slot_code::integer::text,0));
 if not exists(select 1 from public.route_stops s where s.id=new.route_stop_id and s.machine_id=new.machine_id
     and s.route_id=new.route_id and s.status::text not in ('completed','skipped','cancelled','canceled','reviewed') for share)
 then raise exception 'Visit closed or changed'; end if;
 if tg_table_name='xy_pending_slot_changes' then
   if exists(select 1 from public.xy_pending_slot_changes p where p.machine_id=new.machine_id
       and p.slot_code::int=new.slot_code::int and p.status='pending')
   then raise exception 'Product edit already active'; end if;
   if exists(select 1 from public.xy_stop_quantity_syncs q where q.machine_id=new.machine_id
      and q.slot_code::int=new.slot_code::int and q.status='pending')
   then raise exception 'Selection edit already active'; end if;
   return new;
 end if;
 select * into parent from public.xy_pending_slot_changes p where p.machine_id=new.machine_id
   and p.slot_code::int=new.slot_code::int and p.status='pending';
 if parent.id is distinct from new.product_request_id or
   (parent.id is not null and (parent.route_stop_id<>new.route_stop_id or parent.target_vms_product_id<>new.expected_vms_product_id
     or parent.target_stock_qty<>new.expected_xy_qty or parent.slot_code<>new.slot_code))
 then raise exception 'Product dependency changed'; end if;
 if exists(select 1 from public.xy_stop_quantity_syncs q where q.machine_id=new.machine_id
    and q.slot_code::int=new.slot_code::int and q.status='pending'
    and (q.route_stop_id<>new.route_stop_id or q.slot_code<>new.slot_code))
 then raise exception 'Another visit owns this selection'; end if;
 return new;
end $$;
create trigger xy_reserve_product before insert on public.xy_pending_slot_changes for each row execute function public.xy_reserve_visit_lane();
create trigger xy_reserve_selection before insert on public.xy_stop_quantity_syncs for each row execute function public.xy_reserve_visit_lane();

create function public.xy_guard_visit_edit() returns trigger language plpgsql set search_path='' as $$
begin
 if new.edit_token is not distinct from old.edit_token then return new; end if;
 if old.expected_vms_product_id=new.expected_vms_product_id and old.update_stock=new.update_stock
   and (not new.update_stock or old.target_qty=new.target_qty)
   and old.target_price_lyd is not distinct from new.target_price_lyd
   and old.product_request_id is not distinct from new.product_request_id
 then return null; end if;
 -- While the parent still holds the lane, allow complementary fields.
 -- Never replace an explicit value or release a dispatch that may have landed.
 if old.status='pending' and old.product_request_id is not null and old.product_request_id=new.product_request_id
   and old.dispatch_started_at is null and old.expected_vms_product_id=new.expected_vms_product_id
   and old.created_by_user_id=new.created_by_user_id
   and (not old.update_stock or not new.update_stock or old.target_qty=new.target_qty)
   and (old.target_price_lyd is null or new.target_price_lyd is null or old.target_price_lyd=new.target_price_lyd)
   and exists(select 1 from public.xy_pending_slot_changes where id=old.product_request_id and status='pending' for share)
 then
   new.target_price_lyd:=coalesce(new.target_price_lyd,old.target_price_lyd);
   new.expected_price_lyd:=coalesce(new.expected_price_lyd,old.expected_price_lyd);
   if old.update_stock then new.update_stock:=true; new.target_qty:=old.target_qty; end if;
   new.attempt_count:=old.attempt_count+1;
   new.last_attempt_at:=old.last_attempt_at;
   return new;
 end if;
 if old.status in ('pending','conflict') then raise exception 'Existing selection needs verification'; end if;
 new.created_at:=clock_timestamp();
 new.dispatch_started_at:=null;
 return new;
end $$;
create trigger xy_guard_visit_edit before update of edit_token on public.xy_stop_quantity_syncs for each row execute function public.xy_guard_visit_edit();

create function public.xy_pair_visit_count() returns trigger language plpgsql set search_path='' as $$
begin
 insert into public.xy_stop_quantity_syncs(route_id,route_stop_id,machine_id,vms_machine_id,slot_code,expected_vms_product_id,
 expected_xy_qty,target_qty,max_capacity,update_stock,apply_immediately,created_by_user_id,product_request_id,edit_token)
 values(new.route_id,new.route_stop_id,new.machine_id,new.vms_machine_id,new.slot_code,new.target_vms_product_id,
 new.target_stock_qty,new.final_qty,new.observed_capacity,true,true,new.created_by_user_id,new.id,gen_random_uuid())
 on conflict (route_stop_id,slot_code) do update set expected_vms_product_id=excluded.expected_vms_product_id,
 expected_xy_qty=excluded.expected_xy_qty,target_qty=excluded.target_qty,max_capacity=excluded.max_capacity,
 update_stock=true,apply_immediately=true,created_by_user_id=excluded.created_by_user_id,
 product_request_id=new.id,edit_token=excluded.edit_token,status='pending',attempt_count=0,
 last_attempt_at=null,next_attempt_at=now(),verified_at=null,last_error=null,updated_at=now(),
 expected_price_lyd=null,target_price_lyd=null,vms_machine_id=new.vms_machine_id;
 return new;
end $$;
create trigger xy_pair_visit_count after insert on public.xy_pending_slot_changes for each row
 when (new.final_qty is not null and new.final_qty<>new.target_stock_qty) execute function public.xy_pair_visit_count();

create function public.xy_keep_manual_price() returns trigger language plpgsql set search_path='' as $$
begin
 if old.selling_price_source='manual' and new.selling_price_source='vms' then
   new.selling_price:=old.selling_price;
   new.current_selling_price_lyd:=old.current_selling_price_lyd;
   new.selling_price_source:=old.selling_price_source;
   new.price_updated_at:=old.price_updated_at;
 end if;
 return new;
end $$;
create trigger xy_keep_manual_price before update of selling_price_source on public.products
 for each row execute function public.xy_keep_manual_price();
revoke execute on function public.xy_keep_manual_price(),public.xy_pair_visit_count(),public.xy_guard_visit_edit(),public.xy_reserve_visit_lane() from public,anon,authenticated;

notify pgrst, 'reload schema';
