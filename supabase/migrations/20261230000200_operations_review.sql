-- Aggregate projections. Existing ledgers, purchase receipts, CRM issues and
-- route rows remain authoritative. No stored balances or second task queue.
begin;
set local lock_timeout='5s';
create function public.snacky_business_close_v1() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not coalesce(public.snacky_current_profile_has_any_role(array['owner','admin']),false)
 then raise exception 'Management access required' using errcode='42501'; end if;
-- close-start
with clock as (
 select (now() at time zone 'Africa/Tripoli')::date as today
), dates as (
 select today,(today-6)::timestamp at time zone 'Africa/Tripoli' as week_start from clock
), cash as (
 select count(*) filter(where actual_cash_collected is null and custody_status in ('removed','in_storage')) outstanding,
 count(*) filter(where actual_cash_collected is null and custody_status in ('removed','in_storage') and collected_at<date_trunc('day',now() at time zone 'Africa/Tripoli') at time zone 'Africa/Tripoli') carried,
 count(*) filter(where reconciliation_status='variance_review') variances,
 count(*) filter(where reconciliation_status='pending' and counted_at is not null) pending,
 count(*) filter(where counted_at is not null and reconciliation_status in ('pending','variance_review')
   and (cash_period_start is null or cash_period_end is null or cash_period_start>=cash_period_end
    or cash_period_end>collected_at or counted_at<collected_at)) uncertain,
 count(*) filter(where counted_at>=week_start) counted_week
 from public.cash_collections cross join dates where voided_at is null
), purchases as (
 select count(*) filter(where p.status='received' and coalesce(p.received_at,p.created_at)>=week_start
   and nullif(trim(receipt_url),'') is null and nullif(trim(receipt_storage_path),'') is null) missing_receipts,
 count(*) filter(where p.status='draft' and p.expected_delivery_date<=today) due,
 count(*) filter(where p.status='received' and (s.remaining_amount_lyd is null or p.currency is distinct from 'LYD')) unknown_balances,
 sum(s.remaining_amount_lyd) filter(where p.status='received' and p.currency='LYD' and s.remaining_amount_lyd>0) balance
 from public.purchase_orders p left join public.purchase_payment_summary s on s.purchase_order_id=p.id cross join dates
 where p.voided_at is null
), stops as (
 select count(*) filter(where s.status='completed' and s.completed_at>=week_start) done,
 count(*) filter(where s.status='skipped' and r.route_date between today-6 and today) skipped,
 count(*) filter(where s.completed_at>=week_start and s.status='completed' and s.arrived_at<s.completed_at and s.arrived_at>=r.started_at and s.completed_at<=now()) timed,
 round(percentile_cont(.5) within group(order by extract(epoch from (s.completed_at-s.arrived_at))/60)
 filter(where s.completed_at>=week_start and s.status='completed' and s.arrived_at<s.completed_at and s.arrived_at>=r.started_at and s.completed_at<=now())::numeric,1) median_minutes,
 count(*) filter(where r.status::text in ('completed','verified','paid','reviewed','payroll_pending') and s.status::text not in ('completed','skipped','canceled','cancelled')) terminal_open,
 count(*) filter(where r.route_date<=today and r.status in ('assigned','in_progress','pickup_confirmed') and s.status in ('pending','picked','in_progress')) remaining
 from public.routes r join public.route_stops s on s.route_id=r.id cross join dates where r.status<>'cancelled'
), tasks as (
 select count(*) filter(where t.status<>'completed') open,
 count(*) filter(where t.status<>'completed' and t.acknowledged_at is null and t.ack_due_at<now()) overdue,
 count(*) filter(where t.completed_at>=week_start and t.status='completed') done
 from public.crm_tasks t cross join dates where t.archived_at is null and not t.is_practice and t.task_type='field_action'
), sync as (
 select count(*) filter(where q.status='pending') pending,count(*) filter(where q.status='conflict') conflicts
 from (select machine_id,status from public.xy_pending_slot_changes where status in ('pending','conflict')
 union all select machine_id,status from public.xy_stop_quantity_syncs where status in ('pending','conflict')) q
 join public.machines m on m.id=q.machine_id and m.status='active'
), inventory as (
 select count(*) filter(where status in ('open','investigating')) outstanding,
 count(*) filter(where status in ('open','investigating') and detected_at>=week_start) recent
 from public.route_inventory_discrepancies cross join dates
), stock as (
 select machine_id,count(*) lanes,count(*) filter(where capacity is null or capacity<=0 or current_qty is null or current_qty<0 or current_qty>capacity or product_id is null) invalid,
 bool_and(snapshot_id is not null and freshness is distinct from 'stale_verified_fallback') direct,min(captured_at) oldest,max(captured_at) latest
 from public.latest_vms_stock_by_slot lane
 left join (select id as snapshot_id,metadata->>'freshness' as freshness from public.vms_stock_snapshots) snap on snap.snapshot_id=lane.id
 where lane.source_provider='xy' and not exists (
 select 1 from public.xy_hidden_machine_selections h where h.machine_id=lane.machine_id and h.slot_code=lane.slot_code
 ) group by 1
), readiness as (
 select m.id,m.name,m.vms_machine_id is not null mapped,m.location_id is not null linked,
 coalesce(cardinality(m.refill_open_days)>0,false) calendar,coalesce(stock.lanes,0) lanes,
 coalesce(stock.invalid,0) invalid,coalesce(stock.direct and stock.oldest>=now()-interval '30 minutes' and stock.latest<=now(),false) fresh,
 (select count(*) from public.machine_slots s where s.machine_id=m.id and s.active) configured
 from public.machines m left join stock on stock.machine_id=m.id where m.status='active'
), reports as (
 select max(report_end_date) latest from public.vms_import_batches where report_type='monthly_product_profit'
 and status='imported' and is_active and deleted_at is null
)
select jsonb_build_object('day',dates.today,'cash',to_jsonb(cash),'purchases',to_jsonb(purchases),'stops',to_jsonb(stops),
 'tasks',to_jsonb(tasks),'sync',to_jsonb(sync),'inventory',to_jsonb(inventory),'report',reports.latest,
 'liquidityInstalled',to_regclass('public.owner_liquidity_attestations') is not null,
 'salesRun',(select max(completed_at) from public.vms_sync_runs where provider='xy_web' and sync_type='sales_live' and status='completed' and completed_at between now()-interval '90 minutes' and now()),
 'machines',coalesce((select jsonb_agg(to_jsonb(r) order by r.name) from readiness r),'[]'::jsonb))
 from cash,purchases,stops,tasks,sync,inventory,dates,reports
-- close-end
 into result;
 return result;
end $$;

create function public.snacky_supply_review_v1() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not coalesce(public.snacky_current_profile_has_any_role(array['owner','admin','supervisor','warehouse','purchasing']),false)
 then raise exception 'Buying planner access required' using errcode='42501'; end if;
-- supply-start
with clock as (select (now() at time zone 'Africa/Tripoli')::date today),
 report as (
 select b.id,b.report_start_date first_day,b.report_end_date last_day
 from public.vms_import_batches b cross join clock
 where b.report_type='monthly_product_profit' and b.is_active and b.deleted_at is null and b.status='imported'
 and b.report_end_date<=today and b.report_end_date>=b.report_start_date
 order by b.report_end_date desc,b.uploaded_at desc,b.id limit 1
), demand as (
 select internal_product_id product_id,internal_machine_id machine_id,sum(transaction_count) units,
 bool_and(coalesce(transaction_count>=0 and coalesce(refund_count,0)=0,false)) valid
 from public.vms_monthly_product_profit p join report r on r.id=p.import_batch_id group by 1,2
), stock as (
 select machine_id,product_id,sum(current_qty) units,count(*) lanes,sum(capacity) capacity,
 bool_and(coalesce(snapshot_id is not null and freshness is distinct from 'stale_verified_fallback' and current_qty between 0 and capacity and capacity>0 and captured_at between now()-interval '30 minutes' and now(),false)) fresh
 from public.latest_vms_stock_by_slot lane
 left join (select id as snapshot_id,metadata->>'freshness' as freshness from public.vms_stock_snapshots) snap on snap.snapshot_id=lane.id
 where lane.source_provider='xy' and not exists (
 select 1 from public.xy_hidden_machine_selections h where h.machine_id=lane.machine_id and h.slot_code=lane.slot_code
 ) group by 1,2
), sites as (
 select s.product_id,jsonb_agg(jsonb_build_object('name',m.name,'units',s.units,'lanes',s.lanes,'capacity',s.capacity,
 'fresh',s.fresh,'sold',d.units,'valid',d.valid,'days',m.refill_open_days,'excluded',o.excluded_dates,'pause',o.pause_through,
 'calendar',m.refill_policy_notes) order by m.id) sites
 from stock s join public.machines m on m.id=s.machine_id and m.status='active'
 left join demand d on d.machine_id=m.id and d.product_id=s.product_id
 left join public.xy_stock_activity_site_overrides o on o.machine_id=m.id group by 1
), available as (
 select product_id,sum(quantity_on_hand) filter(where location_type='storage') physical,
 sum(quantity_on_hand) filter(where location_type='operator_bag') custody,
 bool_or(quantity_on_hand<0) filter(where location_type in ('storage','operator_bag')) negative
 from public.current_inventory_by_location group by 1
), reservations as (
 select l.product_id,sum(greatest(0,l.planned_qty-l.picked_qty)) reserved
 from public.route_stock_lines l join public.routes r on r.id=l.route_id where r.status in ('draft','assigned','in_progress','pickup_confirmed') group by 1
), checks as (
 select product_id,count(*) cases from public.route_inventory_discrepancies
 where status in ('open','investigating') and detected_at>=now()-interval '30 days' group by 1
), prices as (
 select product_id,unit_cost_lyd,row_number() over(partition by product_id order by po.received_at desc nulls last,po.order_date desc,l.id) rn
 from public.purchase_order_lines l join public.purchase_orders po on po.id=l.purchase_order_id
 where po.status='received' and po.voided_at is null and po.currency='LYD' and l.unit_cost_lyd>0 and l.received_qty>0
), product_rows as (
 select p.id,p.name,p.case_quantity pack,p.current_selling_price_lyd price,coalesce(pr.unit_cost_lyd,nullif(p.last_purchase_cost_lyd,0),p.current_cost_price_lyd) cost,
 old.unit_cost_lyd previous,s.name supplier,s.usual_delivery_days lead,
 coalesce(a.physical,0) physical,coalesce(a.custody,0) custody,a.negative,coalesce(r.reserved,0) reserved,coalesce(c.cases,0) cases,sites.sites
 from public.products p left join public.suppliers s on s.id=p.supplier_id
 left join sites on sites.product_id=p.id left join available a on a.product_id=p.id left join reservations r on r.product_id=p.id
 left join checks c on c.product_id=p.id left join prices pr on pr.product_id=p.id and pr.rn=1 left join prices old on old.product_id=p.id and old.rn=2
 where p.active and (sites.product_id is not null or r.reserved>0 or c.cases>0 or a.negative)
)
select jsonb_build_object('day',today,'start',first_day,'end',last_day,
 'unmapped',(select count(*) from demand where product_id is null or machine_id is null),
 'items',coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from product_rows x),'[]'::jsonb))
 from clock left join report on true
-- supply-end
 into result;
 return result;
end $$;
revoke all on function public.snacky_business_close_v1(),public.snacky_supply_review_v1() from public,anon,authenticated;
grant execute on function public.snacky_business_close_v1(),public.snacky_supply_review_v1() to authenticated;
-- One reminder per employee and area on each Tripoli business date. Never
-- change the underlying assignment, close a stop, create a journal or infer fault.
create function public.snacky_close_reminders_v1() returns integer
language plpgsql security invoker set search_path='' as $$
declare local_now timestamp:=now() at time zone 'Africa/Tripoli'; inserted integer;
begin
 if extract(hour from local_now) not between 17 and 19 then return 0; end if;
 with actionable as (
 select p.id person,'routes' area, count(*) n,'/operator/routes' url,
 'Review remaining stops or return stock' en,'راجع المحطات المتبقية أو أعد المخزون' ar
 from public.profiles p join public.routes r on r.operator_id=p.team_member_id
 where p.active_status='active' and not p.must_change_password and p.role='operator'
 and r.route_date<=local_now::date and r.status in ('in_progress','pickup_confirmed')
 group by p.id
 union all
 select p.id,'cases',count(*),'/issues','Follow up on due complaints and field results','تابع البلاغات المستحقة ونتائج الفحص'
 from public.profiles p join public.issues i on i.assigned_to=p.team_member_id
 where p.active_status='active' and p.role='crm' and not p.must_change_password
 and not i.is_practice and not i.is_historical and i.archived_at is null and i.status not in ('closed','resolved')
 and (i.next_action_date<=local_now::date or (i.field_completed_at is not null and not i.is_waiting and i.next_action_date is null))
 group by p.id
 union all
 select p.id,'field',count(*),'/operator/issues','Check outstanding field work','راجع المهام الميدانية المتبقية'
 from public.profiles p join public.crm_tasks t on t.assigned_to=p.team_member_id join public.issues i on t.issue_id=i.id
 where p.active_status='active' and p.role='operator' and not p.must_change_password
 and not t.is_practice and t.task_type='field_action' and t.archived_at is null and t.status<>'completed' and t.due_date<=local_now::date
 and not i.is_practice and not i.is_historical and i.archived_at is null and i.status not in ('closed','resolved')
 group by p.id
 )
 insert into public.notifications(user_id,type,title,message,title_ar,message_ar,action_url,event_key)
 select person,'operations','Daily close',en||' ('||n||')','إقفال اليوم',ar||' ('||n||')',url,
 'close:'||local_now::date||':'||area||':'||person from actionable
 on conflict(event_key) where event_key is not null do nothing;
 get diagnostics inserted=row_count;
 return inserted;
end $$;
revoke all on function public.snacky_close_reminders_v1() from public,anon,authenticated;
grant execute on function public.snacky_close_reminders_v1() to service_role;
commit;
