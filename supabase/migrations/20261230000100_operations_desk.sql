-- Only the authenticated Next server and secured XY worker access these tables.
begin;
create table public.ops_watch (
 machine_id uuid primary key references public.machines,
 windows jsonb, pause date, coordinator uuid references public.profiles,
 quiet_from int not null default 22 check(quiet_from between 0 and 23),
 quiet_until int not null default 8 check(quiet_until between 0 and 23),
 version int not null default 1, editor uuid references public.profiles,
 check(jsonb_array_length(windows)=7)
);
-- Migrate the seven existing monitoring profiles once. Unknown hours remain null.
-- [start,end) in minutes, Sunday first. Gym Thursday evening is unconfirmed.
insert into public.ops_watch(machine_id,windows,coordinator)
select m.id,case
 when vms_machine_id='2503000217' then '[null,null,null,null,null,[960,1440],null]'::jsonb
 when vms_machine_id='2509000371' then '[[720,1440],[720,1440],[720,1440],[720,1440],[720,1440],[960,1440],[780,1440]]'
 when c.location_type='hospital' then '[[0,1440],[0,1440],[0,1440],[0,1440],[0,1440],[0,1440],[0,1440]]'
 when c.location_type='school' then '[[480,960],[480,960],[480,960],[480,960],[480,960],[],[]]'
 when c.location_type='university' then '[[480,1080],[480,1080],[480,1080],[480,1080],[480,1080],[],[480,1080]]'
 end,(select id from profiles where role='crm' and active_status='active' and full_name='Ahed Mihat' limit 1)
from machines m left join smart_route_machine_context c on c.machine_id=m.id where m.status='active';

create table public.ops_state(
 machine_id uuid primary key references public.machines, sampled timestamptz not null,
 evidence jsonb not null, assessment jsonb not null, hours jsonb not null,
 episode uuid, issue_id uuid references public.issues, since timestamptz
);
create table public.ops_service(
 id uuid primary key default gen_random_uuid(), machines uuid[] not null check(cardinality(machines)>0),
 category text not null check(category in ('internet','inspection')),
 provider text not null, reference text, plan text, due date not null,
 payment text not null check(payment in ('unknown','paid','unpaid')),
 cost numeric check(cost>=0), responsible uuid not null references public.profiles,
 interval_days int check(interval_days between 1 and 3650),
 version int not null default 1, editor uuid not null references public.profiles
);
create table public.ops_event(
 id bigint generated always as identity primary key, at timestamptz default now(),
 kind text not null, ref uuid not null, actor uuid references public.profiles, detail jsonb not null
);
create unique index ops_link_once on ops_event(ref,kind) where kind in ('repeat','recurrence');
create index ops_event_ref on public.ops_event(ref,at desc);
create function public.ops_history() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 insert into ops_event(kind,ref,actor,detail) values(tg_table_name,coalesce((to_jsonb(new)->>'id')::uuid,(to_jsonb(new)->>'machine_id')::uuid),new.editor,to_jsonb(new));
 return new;
end $$;
create trigger service_history after insert or update on ops_service for each row execute function ops_history();
create trigger watch_history after insert or update on ops_watch for each row execute function ops_history();

-- Aggregate server-side, without exposing transactions or stock ledgers to CRM.
create function public.ops_inputs() returns setof jsonb language sql stable set search_path=public,pg_temp as $$
with tx as (
 select t.mapped_machine_id id, greatest(payment_time,delivery_time) stamp,transaction_status status
 from vms_transactions_raw t join vms_import_batches b on b.id=t.import_batch_id
 where b.deleted_at is null and b.status in ('imported','imported_with_warnings','partially_imported')
 and mapped_product_id is not null and greatest(payment_time,delivery_time)<=now()
), sales as (
 select id,max(stamp) filter(where status='successful_sale') sale,
 count(*) filter(where status in ('failed_vend','failed_payment') and stamp>=now()-interval '24 hours') failed
 from tx group by id
), buckets as (
 select id,jsonb_object_agg(k,n) counts from (
 select id,floor(extract(epoch from stamp)/3600)::bigint k,count(*) n from tx where status='successful_sale' and stamp>=now()-interval '60 days' group by 1,2
 ) t group by id
), net as (
 select machine_id,captured_at,network_status,
 extract(isodow from captured_at at time zone 'Africa/Tripoli')=extract(isodow from now() at time zone 'Africa/Tripoli')
 and extract(hour from captured_at at time zone 'Africa/Tripoli')=extract(hour from now() at time zone 'Africa/Tripoli')
 and captured_at<now()-interval '1 day' comparable
 from vms_machine_status_snapshots where captured_at between now()-interval '56 days' and now()
), history as (
 select machine_id,count(*) filter(where comparable) samples,count(*) filter(where comparable and network_status='1') online,
 max(captured_at) filter(where network_status='1') last_online,
 case when max(captured_at) filter(where network_status='1')>now()-interval '12 minutes' then 0
 else count(*) filter(where network_status='0' and captured_at>now()-interval '24 minutes') end offline_run
 from net group by 1
), margins as (
 select s.machine_id,
 case when bool_and(coalesce(p.current_cost_price_lyd>0 and p.current_selling_price_lyd>0,false))
 then avg(p.current_selling_price_lyd-p.current_cost_price_lyd) end margin
 from latest_vms_stock_by_slot s left join products p on p.id=s.product_id
 where s.source_provider='xy' and s.current_qty>0 group by s.machine_id
), queue as (
 select machine_id,count(*) filter(where status='pending') pending,
 count(*) filter(where status='conflict') conflicts,
 jsonb_agg(jsonb_build_object('id',id,'lane',slot_code,'kind',kind,'state',status,'at',updated_at) order by updated_at desc) filter(where status in ('pending','conflict')) changes,
 max(verified_at) verified from (
 select id,machine_id,slot_code,status,updated_at,verified_at,'product' kind from xy_pending_slot_changes union all select id,machine_id,slot_code,status,updated_at,verified_at,'quantity' from xy_stop_quantity_syncs
 ) q group by 1
)
select jsonb_build_object('id',m.id,'name',m.name,'active',true,'windows',w.windows,'days',m.refill_open_days,
'excluded',coalesce(o.excluded_dates,'{}'),'pause',greatest(w.pause,o.pause_through),'status',m.vms_online_status,'checked',m.last_vms_status_at,
'lastOnline',n.last_online,'samples',coalesce(n.samples,0),'online',coalesce(n.online,0),'offlineRun',coalesce(n.offline_run,0),
'stockAt',h.last_observed_at,'slots',coalesce(h.recent_slots,0),'stocked',coalesce(h.recent_stocked_slots,0),
'expected',coalesce((select max((x->>'slots')::int) from jsonb_array_elements(h.hourly) x),0),
'decrease',h.last_decrease_at,'sale',s.sale,'failed',coalesce(s.failed,0),'conflicts',coalesce(q.conflicts,0),'changes',q.changes,'pending',coalesce(q.pending,0),'verified',q.verified,
'minimum',coalesce(o.min_window_hours,case when c.location_type='hospital' then 4 else 2 end),
'threshold',coalesce(o.min_expected_units,case when c.location_type='hospital' then 3 else 5 end),
'margin',g.margin,'hourly',h.hourly,'counts',b.counts,'prior',p.hours)
from machines m left join ops_watch w on w.machine_id=m.id left join xy_stock_activity_site_overrides o on o.machine_id=m.id
left join smart_route_machine_context c on c.machine_id=m.id
left join snacky_xy_stock_activity_history(7) h on h.machine_id=m.id
left join history n on n.machine_id=m.id left join sales s on s.id=m.id left join buckets b on b.id=m.id
left join margins g on g.machine_id=m.id left join queue q on q.machine_id=m.id left join ops_state p on p.machine_id=m.id
where m.status='active'
$$;

create function public.ops_notice(person uuid,k text,label text,body text,ar text,url text) returns void
language sql set search_path=public,pg_temp as $$
 insert into notifications(user_id,type,title,message,title_ar,message_ar,action_url,event_key)
 select id,'operations',label,body,label,ar,url,'ops:'||person||':'||k from profiles
 where id=person and active_status='active' and role in ('crm','owner','admin','supervisor')
 on conflict do nothing
$$;

create function public.ops_publish(stamp timestamptz,rows_in jsonb,cluster uuid[]) returns void
language plpgsql set search_path=public,pg_temp as $$
declare
 r jsonb; a jsonb; e jsonb; m uuid; signal text; previous ops_state; ep uuid; ticket uuid; started timestamptz;
 target uuid; awake boolean; h int:=extract(hour from stamp at time zone 'Africa/Tripoli');
 link text; label text; message text; arabic text; item record; shared boolean; recovered text;
begin
 perform pg_advisory_xact_lock(8067024);
 if exists(select from ops_state where sampled>=stamp) then return; end if;
 for r in select value from jsonb_array_elements(rows_in) loop
  a:=r->'assessment'; e:=r->'evidence'; m:=(e->>'id')::uuid; signal:=a->>'signal';
  select name into label from machines where id=m and status='active';
  if not found then continue; end if;
  select * into previous from ops_state where machine_id=m;
  select p.id,case when quiet_from>quiet_until then h>=quiet_until and h<quiet_from
   else h<quiet_from or h>=quiet_until end into target,awake
  from ops_watch w join profiles p on p.id=w.coordinator and p.active_status='active' and p.role in ('crm','owner','admin','supervisor')
  where w.machine_id=m;
  if target is null then
    select id into target from profiles where active_status='active' and role='crm' order by created_at limit 1;
    awake:=h>=8 and h<22;
  end if;
  link:='/issues?machine_id='||m;

  ep:=previous.episode; ticket:=previous.issue_id; started:=previous.since;
  -- Keep customer-specific resolution and money records separate. Link
  -- repeated symptoms to the first issue without copying customer contacts.
  if awake then
   for item in
    select i.id,prior.id parent,prior.status from issues i cross join lateral (
      select j.id,j.status from issues j where j.machine_id=m and j.issue_type=i.issue_type
       and (j.created_at,j.id)<(i.created_at,i.id) and not j.is_practice and not j.is_historical and j.archived_at is null
       and (j.status not in ('resolved','closed') or j.resolved_at>=i.created_at-interval '48 hours')
       order by (j.status not in ('resolved','closed')) desc,j.created_at,j.id limit 1
    ) prior where i.machine_id=m and i.status not in ('resolved','closed') and not i.is_practice and not i.is_historical
    and i.archived_at is null and i.created_at>stamp-interval '7 days'
    and not exists(select from ops_event where ref=i.id and kind in ('repeat','recurrence'))
   loop
    insert into ops_event(kind,ref,detail) values(case when item.status in ('resolved','closed') then 'recurrence' else 'repeat' end,
      item.id,jsonb_build_object('parent',item.parent,'machine',m)) on conflict do nothing;
    perform ops_notice(target,'repeat:'||item.id,label,'Similar report. Review earlier work before dispatch.','بلاغ مشابه. راجع العمل السابق قبل الإرسال.',link);
   end loop;
  end if;
  shared:=cardinality(cluster)>1 and m=any(cluster);
  if signal='offline' and previous.assessment->>'shared'='true' then shared:=true; end if;
  a:=a||jsonb_build_object('shared',shared);
  if signal in ('offline','quiet') then
   if ep is null or (previous.assessment->>'signal' in ('offline','quiet') and previous.assessment->>'signal' is distinct from signal) then
    ep:=gen_random_uuid(); started:=stamp; ticket:=null;
    insert into ops_event(kind,ref,detail) values(signal,m,a);
   end if;
   if shared then
    message:='Several machines lost connectivity together. Check XY, provider and power before dispatch.';
    arabic:='انقطع الاتصال بعدة ماكينات معاً. تحقق من المنصة والمزوّد والكهرباء قبل الإرسال.';
    if awake and previous.assessment->>'clusterSent' is distinct from 'true' then
     perform ops_notice(target,'cluster:'||floor(extract(epoch from stamp)/3600),'XY',message,arabic,'/issues');
    end if;
    a:=a||jsonb_build_object('clusterSent',awake or previous.assessment->>'clusterSent'='true');
    if stamp-started>interval '2 hours' then
     perform ops_notice(id,'cluster-delay:'||(stamp at time zone 'Africa/Tripoli')::date,'XY','Shared outage persists. Check provider and site power.','انقطاع جماعي مستمر. تحقق من المزوّد والكهرباء.','/issues') from profiles where role='owner';
    end if;
   elsif awake and target is not null and ticket is null then
    message:=case when signal='offline' then 'Unexpected offline readings. Check site power, SIM, router and XY. Cause unknown.'
     else format('No observed stock decrease over %s open hours. Typical decrease %s units, successful transactions %s in comparable windows. Check payment and dispensing. Sales coverage may be incomplete.',a#>>'{gap,hours}',a#>>'{gap,units}',a#>>'{gap,sales}') end;
    arabic:=case when signal='offline' then 'انقطاع غير معتاد. تحقق من الكهرباء والشريحة والراوتر والمنصة. السبب غير مؤكد.'
     else 'لا يوجد انخفاض ملحوظ بالمخزون خلال ساعات نشطة. تحقق من الدفع والتسليم. بيانات البيع قد تكون ناقصة.' end;
    select id into ticket from issues where machine_id=m and issue_type='machine_unavailable' and archived_at is null
      and not is_practice and not is_historical and status not in ('resolved','closed') order by created_at limit 1;
    if ticket is null then
     insert into issues(machine_id,location_id,issue_type,priority,description,next_action,assigned_to)
     select m,x.location_id,'machine_unavailable','high',message||' / '||arabic,'Verify evidence before dispatch',p.team_member_id
     from machines x,profiles p where x.id=m and p.id=target returning id into ticket;
    end if;
    insert into ops_event(kind,ref,detail) values('linked',m,jsonb_build_object('issue',ticket,'episode',ep));
    perform ops_notice(target,ep::text,label,message,arabic,link);
   end if;
   if awake and stamp-started>interval '4 hours' and exists(select from issues where id=ticket and status not in ('resolved','closed')) then
    perform ops_notice(id,'delay:'||ticket,label,'Still abnormal after four hours. Review escalation.','استمرت المشكلة أربع ساعات. راجع التصعيد.',link)
    from profiles where role='owner' and active_status='active';
   end if;
  elsif signal not in ('unknown','check','closed','sync') or (signal='closed' and a->>'network'='online') then
   ep:=null; started:=null; ticket:=null;
  end if;
  if awake then
   for item in select id,field_completed_at from issues where machine_id=m and field_completed_at is not null
    and status not in ('resolved','closed') and not is_waiting and archived_at is null and not is_practice and not is_historical loop
    recovered:=coalesce(r->'recovery'->>item.id::text,'pending');
    if recovered in ('sale','connected') then
     perform ops_notice(target,'recovery:'||item.id||item.field_completed_at,label,
      case when recovered='sale' then 'Sale observed after inspection. Confirm customer outcome.' else 'Connection restored. Verify dispensing separately.' end,
      case when recovered='sale' then 'تم رصد بيع بعد الفحص. تابع مع العميل.' else 'عاد الاتصال. تحقق من التسليم بشكل منفصل.' end,'/issues/'||item.id);
    else
     perform ops_notice(target,'review:'||item.id||item.field_completed_at,label,'Inspection complete. Verify repair evidence and follow up.','اكتمل الفحص. راجع دليل الإصلاح وتابع البلاغ.','/issues/'||item.id);
    end if;
   end loop;
   if (previous.evidence->>'pending')::int>0 and (e->>'pending')::int=0 and (e->>'conflicts')::int=0
    and not exists(select from jsonb_array_elements(previous.evidence->'changes') ch where ch->>'state'='pending'
     and not (exists(select from xy_pending_slot_changes where id=(ch->>'id')::uuid and machine_id=m and status='verified' and verified_at is not null)
       or exists(select from xy_stop_quantity_syncs where id=(ch->>'id')::uuid and machine_id=m and status='verified' and verified_at is not null))) then
    perform ops_notice(target,'sync:'||m|| (e->>'verified'),label,'XY verification recorded. No pending changes visible.','سجلت المنصة تحققاً ولا تظهر تغييرات معلقة.',link);
   end if;
  end if;
  insert into ops_state values(m,stamp,e,a,r->'hours',ep,ticket,started)
  on conflict(machine_id) do update set sampled=stamp,evidence=e,assessment=a,hours=r->'hours',episode=ep,issue_id=ticket,since=started;
 end loop;
 if h between 8 and 21 then
  for item in select * from ops_service where due<=(stamp at time zone 'Africa/Tripoli')::date+7 and exists(select from machines where id=any(machines) and status='active') loop
   perform ops_notice(item.responsible,'due:'||item.id||item.due||case when item.due<=(stamp at time zone 'Africa/Tripoli')::date then ':now' else ':soon' end,item.provider,'Service due '||item.due,'موعد الخدمة '||item.due,'/issues#services');
  end loop;
 end if;
end $$;
alter table ops_watch enable row level security;
alter table ops_event enable row level security;
alter table ops_state enable row level security;
alter table ops_service enable row level security;
revoke all on ops_watch,ops_event,ops_state,ops_service from public,anon,authenticated;
grant select,insert,update on ops_watch,ops_service,ops_state to service_role;
grant select,insert on ops_event to service_role;
grant usage on sequence ops_event_id_seq to service_role;
revoke execute on function ops_history(),ops_inputs(),ops_notice(uuid,text,text,text,text,text),ops_publish(timestamptz,jsonb,uuid[]) from public,anon,authenticated;
grant execute on function ops_inputs(),ops_notice(uuid,text,text,text,text,text),ops_publish(timestamptz,jsonb,uuid[]) to service_role;
commit;
