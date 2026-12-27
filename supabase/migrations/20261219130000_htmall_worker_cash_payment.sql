alter table public.cash_collection_events drop constraint if exists cash_collection_events_type_check;
alter table public.cash_collection_events add constraint cash_collection_events_type_check check (event_type in ('removed','stored','counted','expectation_calculated','reconciled','variance_flagged','variance_resolved','banked','bank_deposit_voided','voided','htmall_worker_payment'));
create unique index if not exists cash_events_htmall_worker_payment_once on public.cash_collection_events(cash_collection_id) where event_type='htmall_worker_payment';
CREATE OR REPLACE FUNCTION public.record_htmall_worker_payment_v1(p_route_id uuid, p_stop_id uuid, p_actor_user_id uuid, p_amount numeric, p_payee text, p_note text, p_submission_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 v_profile public.profiles%rowtype;
 v_stop public.route_stops%rowtype;
 v_route public.routes%rowtype;
 v_receipt public.route_stop_cash_receipts%rowtype;
 v_cash public.cash_collections%rowtype;
 v_existing public.cash_collection_events%rowtype;
 v_manager boolean;
begin
 if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount<=0 or p_amount>100000 or p_amount<>round(p_amount,2)
 or length(trim(coalesce(p_payee,''))) not between 2 and 160 or length(coalesce(p_note,''))>500 or p_submission_id is null then
 raise exception 'Enter the actual amount and worker or recipient.' using errcode='22023';end if;
 select * into v_profile from public.profiles where id=p_actor_user_id and active_status='active' and team_member_id is not null;
 if not found then raise exception 'Active team member required' using errcode='42501';end if;
 v_manager := v_profile.role::text in ('owner','admin') or exists(select 1 from unnest(v_profile.roles) role_name where role_name::text in ('owner','admin'));
 select * into v_route from public.routes where id=p_route_id for share;
 if not found or (not v_manager and v_route.operator_id is distinct from v_profile.team_member_id) then raise exception 'Route access denied' using errcode='42501';end if;
 select * into v_stop from public.route_stops where id=p_stop_id and route_id=p_route_id and machine_id='91ddbc7e-8ea1-44c0-b0dc-82e4883a1836' for share;
 if not found then raise exception 'Only HT Mall machine stops are eligible' using errcode='42501';end if;
 select * into v_receipt from public.route_stop_cash_receipts where route_stop_id=p_stop_id and state='collected' and collection_id is not null;
 if not found then raise exception 'Record the cash collection first' using errcode='23514';end if;
 select * into v_cash from public.cash_collections where id=v_receipt.collection_id and route_id=p_route_id and machine_id=v_stop.machine_id for update;
 if not found then raise exception 'Cash collection does not match the stop' using errcode='23514';end if;
 select * into v_existing from public.cash_collection_events where cash_collection_id=v_cash.id and event_type='htmall_worker_payment';
 if found then
 if v_existing.client_submission_id=p_submission_id and v_existing.amount_lyd=p_amount and v_existing.metadata->>'payee'=trim(p_payee) and coalesce(v_existing.metadata->>'note','')=trim(coalesce(p_note,'')) and v_existing.actor_user_id=p_actor_user_id then
 return jsonb_build_object('id',v_existing.id,'amount',v_existing.amount_lyd,'payee',v_existing.metadata->>'payee','note',v_existing.metadata->>'note','recordedAt',v_existing.event_at);
 end if;
 raise exception 'A worker payment is already recorded for this collection; contact management for correction.' using errcode='23505';end if;
 if v_cash.custody_status not in ('removed','stored','counted') or v_cash.reconciliation_status not in ('pending','variance_review') then raise exception 'This cash collection is already closed' using errcode='23514';end if;
 if not v_manager and (v_stop.status::text in ('completed','skipped','canceled','cancelled') or v_route.status::text in ('completed','cancelled','canceled') or v_cash.custody_status<>'removed' or v_receipt.operator_id is distinct from v_profile.team_member_id) then raise exception 'Only management can add a late worker-payment record' using errcode='42501';end if;
 insert into public.cash_collection_events(cash_collection_id,event_type,actor_user_id,actor_team_member_id,amount_lyd,notes,metadata,client_submission_id)
 values(v_cash.id,'htmall_worker_payment',p_actor_user_id,v_profile.team_member_id,p_amount,'HT Mall machine cash used to pay workers: '||trim(p_payee)||case when trim(coalesce(p_note,''))<>'' then ' — '||trim(p_note) else '' end,jsonb_build_object('route_id',p_route_id,'route_stop_id',p_stop_id,'machine_id',v_stop.machine_id,'payee',trim(p_payee),'note',trim(coalesce(p_note,'')),'purpose','worker_payment','verification','reported_not_approved'),p_submission_id)
 returning * into v_existing;
 return jsonb_build_object('id',v_existing.id,'amount',v_existing.amount_lyd,'payee',v_existing.metadata->>'payee','note',v_existing.metadata->>'note','recordedAt',v_existing.event_at);
end $function$;

revoke all on function public.record_htmall_worker_payment_v1(uuid,uuid,uuid,numeric,text,text,uuid) from public,anon,authenticated;
grant execute on function public.record_htmall_worker_payment_v1(uuid,uuid,uuid,numeric,text,text,uuid) to service_role;
