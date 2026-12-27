CREATE OR REPLACE FUNCTION public.snacky_preserve_owner_milka_oreo_prices_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if old.id in ('e4864ecf-a787-4b20-a056-193710ae74aa'::uuid,'11a0c67d-c150-4086-91cb-572ca8b2037f'::uuid) and old.selling_price_source='manual' and new.selling_price_source='vms' then
 new.selling_price:=old.selling_price; new.current_selling_price_lyd:=old.current_selling_price_lyd; new.selling_price_source:=old.selling_price_source; new.price_updated_at:=old.price_updated_at;
 end if;
 return new;
end $function$;

drop trigger if exists snacky_preserve_owner_milka_oreo_prices_v1 on public.products;
create trigger snacky_preserve_owner_milka_oreo_prices_v1 before update of selling_price,current_selling_price_lyd,selling_price_source on public.products for each row execute function public.snacky_preserve_owner_milka_oreo_prices_v1();
