-- Private incident notices, using the existing authenticated notification inbox
-- and push delivery worker. No disciplinary details on device lock screens.
do $migration$
declare d text; marker text:=' case k'; replacement text;
begin
 select pg_get_functiondef('snacky_notice_private.source(text,uuid)'::regprocedure) into d;
 if position('when ''incident''' in d)>0 then raise exception 'Incident source already exists; review migration'; end if;
 if position(marker in d)=0 then raise exception 'Unexpected notification source definition'; end if;
 replacement:=$source$ case k
 when 'incident' then
  select jsonb_build_object('row',jsonb_build_object('status',x.status::text),'member',x.operator_id,'active',true,'label','Snacky OS','href','/operator')
    into r from public.operator_incidents x where x.id=i;
  return r;$source$;
 execute replace(d,marker,replacement);
end;
$migration$;

create or replace function snacky_notice_private.incident_notice(p_id uuid,p_event text)
returns void language plpgsql security definer set search_path='' as $fn$
declare
 i public.operator_incidents%rowtype;
 u uuid; n public.notifications; nid uuid; k text; en text; ar text;
begin
 if p_event not in ('recorded','updated') then raise exception 'Invalid incident notice event'; end if;
 if not exists(select 1 from snacky_notice_private.settings where enabled) then return; end if;
 select * into i from public.operator_incidents where id=p_id;
 if not found then return; end if;
 u:=snacky_notice_private.member_user(i.operator_id);
 if u is null then return; end if;
 n.user_id:=u; n.recipient_member_id:=i.operator_id; n.source_kind:='incident'; n.source_id:=i.id; n.event_kind:='incident_'||p_event;
 if not coalesce(snacky_notice_private.eligible(n),false) then return; end if;
 k:='operator_incident_v1:'||i.id||':'||i.operator_id||':'||p_event||case when p_event='updated' then ':'||txid_current()::text else '' end;
 en:=case when p_event='recorded' then 'New private account update' else 'Private account update' end;
 ar:=case when p_event='recorded' then 'تحديث جديد خاص بحسابك' else 'تحديث خاص بحسابك' end;
 insert into public.notifications(user_id,type,title,message,action_url,event_key,source_kind,source_id,recipient_member_id,event_kind,title_ar,message_ar)
 values(u,'operator_incident_'||p_event,en,'Open Snacky OS to review your personal performance record.','/operator',k,'incident',i.id,i.operator_id,n.event_kind,ar,'افتح سناكي للاطلاع على سجل الأداء الخاص بك.')
 on conflict(event_key) where event_key is not null do nothing returning id into nid;
 if nid is not null then
  insert into snacky_notice_private.deliveries(notification_id,subscription_id)
   select nid,s.id from public.push_subscriptions s where s.user_id=u and s.is_active on conflict do nothing;
  begin perform snacky_notice_private.wake();
  exception when others then raise warning 'Incident notification wake failed (%); queued for retry',sqlstate; end;
 end if;
end;
$fn$;
revoke all on function snacky_notice_private.incident_notice(uuid,text) from public,anon,authenticated,service_role;

create or replace function snacky_notice_private.incident_changed()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 if tg_op='INSERT' then
  perform snacky_notice_private.incident_notice(new.id,'recorded');
 elsif new.operator_id is distinct from old.operator_id then
  perform snacky_notice_private.incident_notice(new.id,'recorded');
 elsif (new.status,new.deduction_amount_lyd,new.description,new.severity,new.mistake_type,new.incident_date,new.machine_id,new.stop_id) is distinct from
       (old.status,old.deduction_amount_lyd,old.description,old.severity,old.mistake_type,old.incident_date,old.machine_id,old.stop_id) then
  perform snacky_notice_private.incident_notice(new.id,'updated');
 end if;
 return new;
end;
$fn$;
revoke all on function snacky_notice_private.incident_changed() from public,anon,authenticated,service_role;
drop trigger if exists snacky_operator_incident_notice on public.operator_incidents;
create trigger snacky_operator_incident_notice after insert or update on public.operator_incidents for each row execute function snacky_notice_private.incident_changed();
