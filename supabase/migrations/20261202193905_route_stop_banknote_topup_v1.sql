-- Operator-declared one-dinar notes added to the change recycler.
-- A declaration is not a cash receipt, Finance transaction, or verified balance.
create table public.route_stop_banknote_topups (
  route_stop_id uuid primary key references public.route_stops(id) on delete restrict,
  route_id uuid not null references public.routes(id) on delete restrict,
  machine_id uuid not null references public.machines(id) on delete restrict,
  operator_id uuid not null references public.team_members(id) on delete restrict,
  recorded_by uuid not null references public.team_members(id) on delete restrict,
  notes_added smallint not null check (notes_added between 0 and 30),
  source text not null check (source in ('none','collected_cash','other_funds')),
  collection_id uuid unique references public.cash_collections(id) on delete restrict,
  recorded_at timestamptz not null default now(),
  constraint route_stop_banknote_topup_source_check check (
    (notes_added=0 and source='none' and collection_id is null)
    or (notes_added>0 and source in ('collected_cash','other_funds') and (source='collected_cash' or collection_id is null))
  )
);
alter table public.route_stop_banknote_topups enable row level security;
revoke all on public.route_stop_banknote_topups from public, anon, authenticated;
grant select,insert on public.route_stop_banknote_topups to service_role;
create index route_stop_banknote_topups_recorded_idx on public.route_stop_banknote_topups(recorded_at,route_stop_id);

create function public.record_route_stop_banknote_topup_v1(
  p_route_id uuid,p_stop_id uuid,p_machine_id uuid,p_recorded_by uuid,p_notes_added integer,p_source text
) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare r public.routes%rowtype; s public.route_stops%rowtype; v public.route_stop_banknote_topups%rowtype; cash_id uuid;
begin
  if p_notes_added is null or p_notes_added not between 0 and 30 or p_source is null
    or not ((p_notes_added=0 and p_source='none') or (p_notes_added>0 and p_source in ('collected_cash','other_funds'))) then
    raise exception 'Enter zero or the actual number of 1 LYD notes added (1–30), and their source.' using errcode='22023';
  end if;
  select * into r from public.routes where id=p_route_id for update;
  select * into s from public.route_stops where id=p_stop_id for update;
  if r.id is null or r.operator_id is null or s.id is null or s.route_id is distinct from p_route_id or s.machine_id is distinct from p_machine_id then
    raise exception 'Route stop does not match this machine.' using errcode='23514';
  end if;
  if not exists(select 1 from public.team_members where id=p_recorded_by and active_status='active' and coalesce(active,true)) then
    raise exception 'Active team member required.' using errcode='42501';
  end if;
  select * into v from public.route_stop_banknote_topups where route_stop_id=p_stop_id;
  if found then
    if v.route_id is distinct from p_route_id or v.machine_id is distinct from p_machine_id or v.notes_added is distinct from p_notes_added or v.source is distinct from p_source then
      raise exception 'Banknote declaration already saved. Review the original stop before retrying.' using errcode='23514';
    end if;
    return to_jsonb(v);
  end if;
  if r.status::text not in ('in_progress','pickup_confirmed','started','filling','machine_filling','partially_completed','stop_completed')
     or s.status::text not in ('picked','in_progress','arrived','refilling','cash_collected','issue_reported') then
    raise exception 'Only an active machine stop may record a new banknote declaration.' using errcode='23514';
  end if;
  if p_source='collected_cash' then
    select cr.collection_id into cash_id from public.route_stop_cash_receipts cr
      join public.cash_collections c on c.id=cr.collection_id
      where cr.route_stop_id=p_stop_id and cr.route_id=p_route_id and cr.machine_id=p_machine_id
        and cr.state='collected' and c.voided_at is null and c.custody_status<>'voided'
        and exists(select 1 from public.cash_collection_machines cm where cm.cash_collection_id=c.id and cm.machine_id=p_machine_id)
        and (select count(*) from public.cash_collection_machines cm where cm.cash_collection_id=c.id)=1;
  end if;
  insert into public.route_stop_banknote_topups(route_stop_id,route_id,machine_id,operator_id,recorded_by,notes_added,source,collection_id)
    values(p_stop_id,p_route_id,p_machine_id,r.operator_id,p_recorded_by,p_notes_added,p_source,cash_id)
    returning * into v;
  return to_jsonb(v);
end $$;
revoke all on function public.record_route_stop_banknote_topup_v1(uuid,uuid,uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.record_route_stop_banknote_topup_v1(uuid,uuid,uuid,uuid,integer,text) to service_role;
