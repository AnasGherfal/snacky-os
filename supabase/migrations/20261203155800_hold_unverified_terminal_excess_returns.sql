-- Preserve the physical return and original route-custody receipt, but immediately
-- reserve unexplained excess outside sellable storage in the SAME transaction.
-- Existing historical returns are deliberately not replayed or re-deducted.
create or replace function public.snacky_hold_terminal_excess_return_v1()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_line public.route_inventory_reconciliation_lines%rowtype;
  v_discrepancy public.route_inventory_discrepancies%rowtype;
  v_hold integer;
  v_hold_id uuid;
begin
  if new.source_type is distinct from 'route_terminal_reconciliation'
     or new.reason::text <> 'operator_bag_to_storage'
     or new.from_entity_type::text <> 'operator_bag'
     or new.to_entity_type::text <> 'storage' then return new; end if;

  select * into v_line from public.route_inventory_reconciliation_lines l
    where l.id=new.source_id and l.route_id=new.related_route_id
      and l.product_id=new.product_id and l.bag_owner_id=new.from_entity_id;
  if not found or v_line.counted_quantity is distinct from new.quantity then
    raise exception 'Terminal return does not match its physical count.' using errcode='23514';
  end if;
  v_hold := greatest(v_line.counted_quantity-greatest(v_line.ledger_quantity,0),0);
  if v_hold=0 then return new; end if;
  select * into v_discrepancy from public.route_inventory_discrepancies d
    where d.id=v_line.discrepancy_id and d.source_id=v_line.id
      and d.source_type='route_terminal_reconciliation_line'
      and d.status='open' and d.difference_quantity>0
      and d.route_id=v_line.route_id and d.product_id=v_line.product_id;
  if not found then raise exception 'Unexplained physical return lacks its review case.' using errcode='23514'; end if;
  if not exists(select 1 from public.route_inventory_reconciliations r
      where r.id=v_line.reconciliation_id and r.storage_location_id=new.to_entity_id)
  then raise exception 'Excess return destination does not match its reconciliation.' using errcode='23514'; end if;

  -- The incoming physical return and this availability hold commit together.
  -- The adjustment endpoint is deliberately excluded from available inventory.
  insert into public.inventory_movements(
    product_id,quantity,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
    reason,related_route_id,source_type,source_id,idempotency_key,created_by,notes
  ) values (
    new.product_id,v_hold,'storage',new.to_entity_id,'adjustment',null,
    'stock_count_adjustment',new.related_route_id,'route_terminal_excess_hold',v_line.id,
    'route-terminal-excess-hold:'||v_line.id::text,new.created_by,
    'Pending physical excess return review; not available for pickup. Physically segregate these units until approved.'
  ) returning id into v_hold_id;

  update public.route_inventory_discrepancies d
  set details=d.details||jsonb_build_object('excess_return_hold',jsonb_build_object(
      'status','held','quantity',v_hold,'storage_location_id',new.to_entity_id,
      'hold_movement_id',v_hold_id,'physical_return_movement_id',new.id,
      'physical_return_quantity',new.quantity,'available_return_quantity',new.quantity-v_hold
    )),updated_at=clock_timestamp()
  where d.id=v_discrepancy.id;
  return new;
end;
$function$;
revoke all on function public.snacky_hold_terminal_excess_return_v1() from public,anon,authenticated,service_role;

create or replace function public.snacky_release_terminal_excess_return_v1()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_hold public.inventory_movements%rowtype;
  v_release public.inventory_movements%rowtype;
  v_line public.route_inventory_reconciliation_lines%rowtype;
  v_release_id uuid;
begin
  if old.source_type <> 'route_terminal_reconciliation_line'
     or old.difference_quantity<=0 or old.status is not distinct from new.status
     or new.status not in ('resolved','accepted_loss','voided') then return new; end if;

  -- Find the immutable hold rather than trusting editable JSON metadata.
  select * into v_hold from public.inventory_movements m
    where m.idempotency_key='route-terminal-excess-hold:'||old.source_id::text
    for update;
  if not found then return new; end if; -- legacy case: never credit historical stock
  if auth.uid() is null
     or not public.snacky_current_profile_has_any_role(array['owner','admin','supervisor'])
     or pg_catalog.current_setting('snacky.route_inventory_review_discrepancy_id',true) is distinct from old.id::text
     or new.status<>'resolved'
     or new.resolution_type is distinct from 'accept_reconciled_variance'
     or nullif(btrim(coalesce(new.resolution_notes,'')),'') is null
  then raise exception 'Management must explicitly verify and approve held physical returns before releasing stock.' using errcode='42501'; end if;

  select * into v_line from public.route_inventory_reconciliation_lines l
    where l.id=old.source_id and l.discrepancy_id=old.id and l.route_id=old.route_id;
  if not found
     or v_hold.source_type is distinct from 'route_terminal_excess_hold'
     or v_hold.source_id is distinct from v_line.id
     or v_hold.related_route_id is distinct from old.route_id
     or v_hold.product_id is distinct from old.product_id
     or v_hold.quantity is distinct from greatest(v_line.counted_quantity-greatest(v_line.ledger_quantity,0),0)
     or v_hold.from_entity_type::text <> 'storage' or v_hold.to_entity_type::text <> 'adjustment'
     or not exists(select 1 from public.inventory_movements m where m.id=v_line.return_movement_id
          and m.product_id=old.product_id and m.quantity=v_line.counted_quantity
          and m.source_type='route_terminal_reconciliation' and m.source_id=v_line.id
          and m.from_entity_type::text='operator_bag' and m.from_entity_id=v_line.bag_owner_id
          and m.to_entity_type::text='storage' and m.to_entity_id=v_hold.from_entity_id)
     or exists(select 1 from public.inventory_movements m where m.reversed_movement_id in (v_hold.id,v_line.return_movement_id))
  then raise exception 'Held return evidence is inconsistent; investigate before release.' using errcode='23514'; end if;

  select * into v_release from public.inventory_movements m
    where m.idempotency_key='route-terminal-excess-release:'||v_line.id::text for update;
  if found then
    if v_release.source_type is distinct from 'route_terminal_excess_release'
       or v_release.source_id is distinct from v_line.id
       or v_release.product_id is distinct from v_hold.product_id
       or v_release.quantity is distinct from v_hold.quantity
       or v_release.related_route_id is distinct from v_hold.related_route_id
       or v_release.from_entity_type::text<>'adjustment' or v_release.to_entity_type::text<>'storage'
       or v_release.to_entity_id is distinct from v_hold.from_entity_id
       or exists(select 1 from public.inventory_movements m where m.reversed_movement_id=v_release.id)
    then raise exception 'Prior excess-return release needs investigation.' using errcode='23514'; end if;
    v_release_id:=v_release.id;
  else
    if not exists(select 1 from public.storage_locations s where s.id=v_hold.from_entity_id and s.active)
    then raise exception 'Return storage is no longer active; investigate before release.' using errcode='23514'; end if;
    insert into public.inventory_movements(
      product_id,quantity,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
      reason,related_route_id,source_type,source_id,idempotency_key,created_by,notes
    ) values (
      v_hold.product_id,v_hold.quantity,'adjustment',null,'storage',v_hold.from_entity_id,
      'stock_count_adjustment',old.route_id,'route_terminal_excess_release',v_line.id,
      'route-terminal-excess-release:'||v_line.id::text,public.snacky_current_team_member_id(),
      'Management verified held return: '||new.resolution_notes
    ) returning id into v_release_id;
  end if;
  new.details:=coalesce(new.details,'{}'::jsonb)||jsonb_build_object('excess_return_hold',
    coalesce(old.details->'excess_return_hold','{}'::jsonb)||jsonb_build_object(
      'status','released','quantity',v_hold.quantity,'storage_location_id',v_hold.from_entity_id,
      'hold_movement_id',v_hold.id,'release_movement_id',v_release_id,'reviewed_at',clock_timestamp()
    ));
  return new;
end;
$function$;
revoke all on function public.snacky_release_terminal_excess_return_v1() from public,anon,authenticated,service_role;

create trigger snacky_hold_terminal_excess_return_v1
after insert on public.inventory_movements
for each row when (new.source_type='route_terminal_reconciliation' and new.reason::text='operator_bag_to_storage')
execute function public.snacky_hold_terminal_excess_return_v1();

create trigger snacky_release_terminal_excess_return_v1
before update of status on public.route_inventory_discrepancies
for each row when (old.status is distinct from new.status)
execute function public.snacky_release_terminal_excess_return_v1();

notify pgrst,'reload schema';
