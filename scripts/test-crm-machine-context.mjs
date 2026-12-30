import test from 'node:test';
import assert from 'node:assert/strict';
import {machineContext} from '../src/lib/crm-machine-context.ts';

const now=new Date('2026-12-30T09:00:00Z');
const xy={vms_machine_id:'a',last_vms_status_at:now.toISOString(),vms_online_status:'1'};
const report={id:'a',issue_type:'money_no_product',created_at:now.toISOString(),field_completed_at:null,customer_phone:'private'};

test('online status does not suppress complaints or expose contact and staff identifiers',()=>{
 const result=machineContext(xy,[report],[{issue_id:'a',assigned_to:'private'}],now);
 assert.equal(result.connection.state,'online');
 assert.equal(result.reports[0].field,'assigned');
 assert.ok(!JSON.stringify(result).includes('private'));
});
test('missing evidence stays distinct from no visible work',()=>{
 assert.deepEqual(machineContext(null,null,null),{connection:null,reports:null,more:false});
 assert.equal(machineContext(xy,[report],null,now).reports[0].field,'unknown');
 assert.equal(machineContext(xy,[report],[],now).reports[0].field,'none');
 assert.equal(machineContext({...xy,last_vms_status_at:'2026-12-30T08:00:00Z'},[],[],now).connection.state,'stale');
});
test('show three latest cases, keep tasks scoped and preserve follow-up after field completion',()=>{
 const cases=['a','b','c','d'].map(id=>({...report,id,field_completed_at:now.toISOString()}));
 const result=machineContext({...xy,vms_online_status:'0'},cases,[{issue_id:'b',assigned_to:null},{issue_id:'c',assigned_to:'op'}],now);
 assert.equal(result.connection.state,'offline');
 assert.deepEqual(result.reports.map(x=>x.field),['verify','queue','assigned']);
 assert.equal(result.more,true);
});

test('the CRM preview isolates raw fleet access and drops results on machine change',async()=>{
 const {readFileSync}=await import('node:fs');
 const api=readFileSync('src/app/api/crm/issue-duplicates/route.ts','utf8');
 const view=readFileSync('src/components/CrmMachineContext.tsx','utf8');
 const form=readFileSync('src/components/CrmForm.tsx','utf8');
 assert.match(api,/profile\.must_change_password.*403/);
 assert.match(api,/fleet\?\.from\('machines'\)[\s\S]*?\.eq\('id',machineId\)\.eq\('status','active'\)/);
 assert.match(api,/client\.from\('issues'\)/);
 assert.match(api,/client\.from\('crm_tasks'\)/);
 assert.match(form,/CrmMachineContext key=\{values.machine_id\}/);
 assert.match(view,/controller\.abort\(\)/);
 assert.match(view,/!controller.signal.aborted/);
});
