import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {optionalSameOrigin} from '../src/lib/request-origin.ts';

const page=fs.readFileSync('src/app/operations-health/page.tsx','utf8');
const button=fs.readFileSync('src/components/DataHealthActionButton.tsx','utf8');
const api=fs.readFileSync('src/app/api/data-health/action/route.ts','utf8');
const migration=fs.readFileSync('supabase/migrations/20261002174500_data_health_cleanup_controls.sql','utf8');

test('Data Health cleanup uses signed-in role-checked RPCs',()=>{
 assert.ok(page.includes('getAuthenticatedSupabaseServerClient'));
 assert.ok(!page.includes('getSupabaseAdminClient'));
 assert.ok(page.includes('snacky_data_health_workspace_v1'));
 assert.ok(migration.includes('Owner or admin access required'));
 assert.ok(migration.toLowerCase().includes('create or replace function data_health_private.workspace'));
 const workspaceStart=migration.toLowerCase().indexOf('create or replace function public.snacky_data_health_workspace_v1');
 const workspaceEnd=migration.toLowerCase().indexOf('revoke all on function public.snacky_data_health_workspace_v1',workspaceStart);
 const publicWorkspace=migration.slice(workspaceStart,workspaceEnd);
 assert.ok(workspaceStart>=0&&workspaceEnd>workspaceStart);
 assert.ok(!/security definer/i.test(publicWorkspace));
 assert.ok(publicWorkspace.includes('select data_health_private.workspace()'));
});

test('stale refill cancellation is guarded by age state inventory and route safety',()=>{
 for(const text of ["refill.status::text not in ('draft','assigned')","older than 48 hours","related_refill_order_id=refill.id","route_status not in ('completed','cancelled')"])assert.ok(migration.includes(text));
 assert.ok(page.includes('Picked stock requires manual inventory review'));
});

test('VMS cleanup is a soft archive of abandoned zero-import batches only',()=>{
 for(const text of ["batch.status not in ('draft','previewed','failed')","coalesce(batch.rows_imported,0)<>0","coalesce(batch.is_active,false)","set deleted_at=clock_timestamp(),deleted_by=me,delete_reason=reason_text,is_active=false"])assert.ok(migration.includes(text));
 assert.ok(page.includes('Archive abandoned batch'));
});

test('cash legacy classification does not reconcile or alter money',()=>{
 assert.ok(migration.includes('cash_classifications'));
 assert.ok(migration.includes('legacy_backlog'));
 assert.ok(!migration.includes("set reconciliation_status='matched'"));
 assert.ok(!migration.includes('set actual_cash_collected'));
 assert.ok(page.includes('Classification does not reconcile cash, change amounts, or post Finance'));
});

test('negative stock is tracked and cannot be closed while still negative',()=>{
 assert.ok(migration.includes('inventory_cases'));
 assert.ok(migration.includes('where i.quantity_on_hand<0'));
 assert.ok(migration.includes('Inventory is still negative. Correct the physical/ledger balance before resolving this case.'));
 assert.ok(page.includes('Snacky OS never invents stock'));
 assert.ok(page.includes('Close corrected case'));
});

test('cleanup API is owner admin same-origin and all UI actions require explicit server confirmation',()=>{
 assert.ok(api.includes("if(!optionalSameOrigin(request))"));
 assert.equal(optionalSameOrigin(new Request('https://snacky.invalid/api/data-health/action',{method:'POST',headers:{origin:'https://attacker.invalid','sec-fetch-site':'cross-site'}})),false);
 assert.equal(optionalSameOrigin(new Request('http://internal:8080/api/data-health/action',{method:'POST',headers:{origin:'https://snacky.invalid',host:'snacky.invalid','x-forwarded-proto':'https','sec-fetch-site':'same-origin'}})),true);
 assert.ok(api.includes("hasAnyRole(profile,['owner','admin'])"));
 assert.ok(api.includes('snacky_data_health_command_v1'));
 assert.ok(button.includes('/api/data-health/action'));
 assert.ok(button.includes('Reason / audit note'));
});
