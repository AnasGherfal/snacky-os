-- Official XY catalog only; no warehouse movements or vending commands.
create or replace function public.snacky_import_xy_catalog_v1(p_rows jsonb,p_run_id uuid,p_captured_at timestamptz)
returns jsonb language plpgsql security invoker set search_path=''
as $function$
declare
  r jsonb; v_id text; v_name text; v_sku text; v_barcode text; v_external text; v_image text;
  v_cost numeric; v_sale numeric; v_map public.vms_product_mappings%rowtype;
  v_p public.products%rowtype; v_pid uuid; v_ids uuid[]; v_count integer;
  v_result jsonb:='[]'::jsonb; v_status text; v_image_needed boolean; v_reason text;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>2000 then
    raise exception 'Invalid XY catalog batch';
  end if;
  if not exists(select 1 from public.vms_sync_runs s where s.id=p_run_id and s.provider='xy'
    and s.sync_type in ('products','all') and s.status in ('running','completed','completed_with_warnings')) then
    raise exception 'Invalid official XY catalog sync run';
  end if;
  -- Serialize with manual catalog edits and mapping writes. No HTTP in this transaction.
  lock table public.products,public.vms_product_mappings in share row exclusive mode;
  for r in select value from jsonb_array_elements(p_rows) loop
    v_id:=btrim(coalesce(r->>'vms_product_id','')); v_name:=btrim(coalesce(r->>'name',''));
    v_external:=nullif(btrim(coalesce(r->>'external_id','')),'');
    v_barcode:=nullif(btrim(coalesce(r->>'barcode','')),'');
    v_image:=nullif(btrim(coalesce(r->>'image_url','')),'');
    v_pid:=null; v_map:=null; v_p:=null; v_status:='review'; v_image_needed:=false; v_reason:=null;
    if v_id='' or lower(v_id) in ('null','undefined') or v_id ~ '^0+$' or v_name='' or v_name in ('未设置','Unknown XY product')
      or length(v_id)>128 or length(v_name)>300 then
      v_reason:='invalid_or_placeholder';
    elsif (select count(*) from jsonb_array_elements(p_rows) j where lower(btrim(j->>'vms_product_id'))=lower(v_id))<>1 then
      v_reason:='duplicate_vendor_id';
    else
      select count(*) into v_count from public.vms_product_mappings m where lower(btrim(m.vms_product_id))=lower(v_id);
      if v_count>1 then v_reason:='ambiguous_vendor_id';
      elsif v_count=1 then
        select * into v_map from public.vms_product_mappings m where lower(btrim(m.vms_product_id))=lower(v_id);
        if v_map.match_status='ignored' or v_map.status='ignored' then v_reason:='ignored';
        elsif v_map.product_id is not null and v_map.match_status='confirmed' then
          v_pid:=v_map.product_id; v_status:='matched';
        elsif v_map.product_id is not null then v_reason:='unconfirmed_existing_link';
        end if;
      end if;
      if v_reason is null and v_pid is null then
        -- Strong identifiers only. A similar name is a review signal, never a link.
        select array_agg(distinct p.id) into v_ids from public.products p
        where lower(btrim(p.sku))=lower(v_id)
           or (v_external is not null and lower(btrim(p.sku))=lower(v_external))
           or (v_barcode is not null and btrim(p.barcode)=v_barcode);
        if coalesce(cardinality(v_ids),0)>1 then v_reason:='conflicting_identifiers';
        elsif cardinality(v_ids)=1 then
          if exists(select 1 from public.vms_product_mappings m where m.product_id=v_ids[1]
             and lower(btrim(coalesce(m.vms_product_id,'')))<>lower(v_id)) then
            v_reason:='already_linked_to_another_xy_id';
          else v_pid:=v_ids[1]; v_status:='linked'; end if;
        elsif exists(select 1 from public.products p where
          lower(regexp_replace(btrim(p.name),'[^[:alnum:]]','','g'))=lower(regexp_replace(v_name,'[^[:alnum:]]','','g'))
          or (not exists(select 1 from public.vms_product_mappings m where m.product_id=p.id)
            and exists(select 1 from regexp_split_to_table(lower(v_name),'[^[:alnum:]]+') t(token)
              where length(t.token)>=4 and t.token=any(regexp_split_to_array(lower(p.name),'[^[:alnum:]]+'))))
        ) then v_reason:='possible_existing_product';
        elsif exists(select 1 from jsonb_array_elements(p_rows) j where lower(btrim(j->>'vms_product_id'))<>lower(v_id)
          and (lower(regexp_replace(btrim(j->>'name'),'[^[:alnum:]]','','g'))=lower(regexp_replace(v_name,'[^[:alnum:]]','','g'))
            or (v_barcode is not null and btrim(j->>'barcode')=v_barcode)
            or (v_external is not null and lower(btrim(j->>'external_id'))=lower(v_external)))) then
          v_reason:='duplicate_catalog_identity';
        else
          v_sku:=coalesce(v_external,v_id);
          v_cost:=case when jsonb_typeof(r->'cost')='number' then (r->>'cost')::numeric else 0 end;
          v_sale:=case when jsonb_typeof(r->'selling')='number' then (r->>'selling')::numeric else 0 end;
          if v_cost<0 or v_sale<0 or v_cost>999999 or v_sale>999999 then v_reason:='invalid_price';
          else
            insert into public.products(sku,name,barcode,category,cost_price,current_cost_price_lyd,
              selling_price,current_selling_price_lyd,vms_selling_price_lyd,cost_price_source,selling_price_source,
              import_source,last_vms_seen_at,price_updated_at,active)
            values(v_sku,v_name,v_barcode,'needs_review',round(v_cost,2),v_cost,round(v_sale,2),v_sale,
              case when v_sale>0 then v_sale else null end,
              case when v_cost>0 then 'vms' else 'initial_import' end,
              case when v_sale>0 then 'vms' else 'initial_import' end,'xy_catalog',p_captured_at,now(),true)
            returning id into v_pid;
            v_status:='created';
          end if;
        end if;
      end if;
      if v_reason is null and v_pid is not null then
        select * into strict v_p from public.products p where p.id=v_pid;
        v_cost:=case when jsonb_typeof(r->'cost')='number' and (r->>'cost')::numeric between 0 and 999999 then (r->>'cost')::numeric else null end;
        v_sale:=case when jsonb_typeof(r->'selling')='number' and (r->>'selling')::numeric between 0 and 999999 then (r->>'selling')::numeric else null end;
        v_image_needed:=v_p.active and v_image is not null and (nullif(v_p.image_url,'') is null or v_map.vms_image_url is distinct from v_image);
        -- Do not overwrite historical purchase cost or explicit manual cost.
        if v_p.active then
          update public.products p set
            name=case when not exists(select 1 from public.products other where other.id<>p.id and lower(btrim(other.name))=lower(v_name)) then v_name else p.name end,
            barcode=case when v_barcode is not null and not exists(select 1 from public.products other where other.id<>p.id and btrim(other.barcode)=v_barcode) then v_barcode else p.barcode end,
            cost_price=case when v_cost>0 and p.last_purchase_line_id is null and p.cost_price_source not in ('manual','latest_purchase') then round(v_cost,2) else p.cost_price end,
            current_cost_price_lyd=case when v_cost>0 and p.last_purchase_line_id is null and p.cost_price_source not in ('manual','latest_purchase') then v_cost else p.current_cost_price_lyd end,
            cost_price_source=case when v_cost>0 and p.last_purchase_line_id is null and p.cost_price_source not in ('manual','latest_purchase') then 'vms' else p.cost_price_source end,
            selling_price=case when v_sale>0 then round(v_sale,2) else p.selling_price end,
            current_selling_price_lyd=case when v_sale>0 then v_sale else p.current_selling_price_lyd end,
            vms_selling_price_lyd=coalesce(v_sale,p.vms_selling_price_lyd),
            selling_price_source=case when v_sale>0 then 'vms' else p.selling_price_source end,
            last_vms_seen_at=p_captured_at,updated_at=now()
          where p.id=v_pid;
        else v_status:='archived'; end if;
        if v_map.id is null then
          insert into public.vms_product_mappings(vms_product_id,vms_product_code,vms_product_name,product_id,snacky_product_id,match_status,status,confidence_score,
            vms_third_party_product_id,vms_barcode,vms_image_url,vms_cost_price_lyd,vms_selling_price_lyd,last_seen_at,vms_raw_metadata)
          values(v_id,v_id,v_name,v_pid,v_pid,'confirmed','confirmed',1,v_external,v_barcode,v_image,v_cost,v_sale,p_captured_at,jsonb_build_object('provider','xy','sync_run_id',p_run_id,'raw',r->'raw'));
        else
          update public.vms_product_mappings m set product_id=v_pid,snacky_product_id=v_pid,
            vms_product_name=v_name,match_status='confirmed',status='confirmed',confidence_score=1,
            vms_third_party_product_id=v_external,vms_barcode=v_barcode,vms_image_url=v_image,
            vms_cost_price_lyd=v_cost,vms_selling_price_lyd=v_sale,last_seen_at=p_captured_at,
            vms_raw_metadata=jsonb_build_object('provider','xy','sync_run_id',p_run_id,'raw',r->'raw')
          where m.id=v_map.id;
        end if;
      elsif v_reason not in ('ignored','ambiguous_vendor_id','duplicate_vendor_id') and v_map.id is null then
        -- Persist unresolved official catalog identities for management review.
        insert into public.vms_product_mappings(vms_product_id,vms_product_code,vms_product_name,match_status,status,
          vms_third_party_product_id,vms_barcode,vms_image_url,last_seen_at,vms_raw_metadata)
        values(v_id,v_id,v_name,'needs_review','needs_review',v_external,v_barcode,v_image,p_captured_at,
          jsonb_build_object('provider','xy','sync_run_id',p_run_id,'review_reason',v_reason,'raw',r->'raw'))
        on conflict do nothing;
      elsif v_map.id is not null and v_map.product_id is null and v_reason not in ('ignored','ambiguous_vendor_id','duplicate_vendor_id') then
        update public.vms_product_mappings m set last_seen_at=p_captured_at,
          vms_raw_metadata=jsonb_build_object('provider','xy','sync_run_id',p_run_id,'review_reason',v_reason,'raw',r->'raw')
        where m.id=v_map.id;
      end if;
    end if;
    v_result:=v_result||jsonb_build_array(jsonb_build_object('vms_product_id',v_id,'product_id',v_pid,'status',v_status,'reason',v_reason,'image_needs_cache',v_image_needed));
  end loop;
  return v_result;
end;
$function$;
revoke all on function public.snacky_import_xy_catalog_v1(jsonb,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.snacky_import_xy_catalog_v1(jsonb,uuid,timestamptz) to service_role;
notify pgrst,'reload schema';
