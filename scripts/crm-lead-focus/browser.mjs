// Real local Auth/REST/database and the production app. Never uses production data.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,openSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {createClient} from '@supabase/supabase-js';
const require=createRequire(import.meta.url);
const {chromium}=require('../../.qa/browser/node_modules/playwright');
const AxeBuilder=require('../../.qa/browser/node_modules/@axe-core/playwright').default;
const out='diagnostics/crm-lead-focus';mkdirSync(out,{recursive:true});
const status=Object.fromEntries(readFileSync('.qa/local-status.env','utf8').split('\n').map(l=>l.match(/^([A-Z_]+)="(.*)"$/)).filter(Boolean).map(m=>[m[1],m[2]]));
assert.equal(new URL(status.API_URL).hostname,'127.0.0.1');assert.equal(new URL(status.API_URL).port,'54321');
assert.ok(status.ANON_KEY&&status.SERVICE_ROLE_KEY);
const app='http://localhost:3000',env={...process.env,NEXT_PUBLIC_SNACKY_LEAD_FOCUS_ENABLED:'true',NEXT_PUBLIC_SUPABASE_URL:status.API_URL,NEXT_PUBLIC_SUPABASE_ANON_KEY:status.ANON_KEY,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,NEXT_PUBLIC_APP_URL:app};
const pg={...process.env,PGHOST:'127.0.0.1',PGPORT:'54322',PGUSER:'postgres',PGDATABASE:'postgres',PGPASSWORD:'postgres'};
function sql(q){const r=spawnSync('psql',['-X','-At','-v','ON_ERROR_STOP=1','-c',q],{env:pg,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();}
const admin=createClient(status.API_URL,status.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}}),accounts={};
const password=`Isolated-${randomUUID()}-A9!`;
for(const role of ['owner','crm','other','operator']){
  const actualRole=role==='other'?'crm':role,email=`lead-table-${role}@example.invalid`;
  const u=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(u.error);
  const id=u.data.user.id,member=randomUUID();
  assert.ifError((await admin.from('team_members').insert({id:member,auth_user_id:id,full_name:`Fixture ${role}`,email,role:actualRole,roles:[actualRole],active:true,active_status:'active'})).error);
  assert.ifError((await admin.from('profiles').upsert({id,team_member_id:member,full_name:`Fixture ${role}`,email,role:actualRole,roles:[actualRole],active_status:'active',must_change_password:false})).error);
  const client=createClient(status.API_URL,status.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  assert.ifError((await client.auth.signInWithPassword({email,password})).error);accounts[role]={email,id,member,client};
}
const fixtureMarker='Lead table acceptance';
// Historical repository seed rows remain intact; scope count assertions to this test's records.
async function rpc(role,section='lead',filters={},id=null){
 const r=section==='lead'&&!id?await accounts[role].client.rpc('snacky_crm_lead_desk_v1',{p_filters:{q:fixtureMarker,...filters}}):await accounts[role].client.rpc('snacky_crm_workspace_v1',{p_section:section,p_id:id,p_filters:{q:fixtureMarker,...filters}});assert.ifError(r.error);return r.data;
}
const today=sql("select (now() at time zone 'Africa/Tripoli')::date"),yesterday=sql("select (now() at time zone 'Africa/Tripoli')::date-1");
const leads=Array.from({length:45},(_,n)=>({
 id:randomUUID(),place_name:n===44?'Zebra final-page target':'Training place '+String(n).padStart(2,'0')+' — مدرسة تدريبية',
 place_type:n%2?'school':'hospital',status:n===2?'negotiating':'interested',priority:n%5===0?'high':'normal',
 contact_person_name:'Office contact',contact_phone:'0911234567',contact_whatsapp:'0911234567',
 assigned_to_user_id:n<5?accounts.crm.member:accounts.owner.member,created_by_member_id:accounts.owner.member,
 area:n%2?'East':'West',visibility:'team',next_action:'Call the administrator and record the result',
 next_action_date:n===1?yesterday:today,is_practice:false,is_archived:false,notes:fixtureMarker,
}));
const privateLead={...leads[0],id:randomUUID(),place_name:'Private other-employee fixture',visibility:'assigned',assigned_to_user_id:accounts.other.member,created_by_member_id:accounts.other.member};
const archived={...leads[0],id:randomUUID(),place_name:'Archived fixture',is_archived:true};
const practice={...leads[0],id:randomUUID(),place_name:'Practice fixture',is_practice:true};
assert.ifError((await admin.from('location_pipeline_leads').insert([...leads,privateLead,archived,practice])).error);
const ledger=()=>sql("select jsonb_build_object('routes',(select count(*) from public.routes),'inventory',(select count(*) from public.inventory_movements),'finance',(select count(*) from public.financial_transactions))::text");
const baseline=ledger(),results=[],pageErrors=[];let browser,server;
async function check(name,fn){
 try{await fn();results.push({name,status:'passed'});console.log('PASS '+name);}
 catch(e){results.push({name,status:'failed',message:String(e.message).slice(0,1600),stack:String(e.stack??'').slice(0,4000)});let i=0;for(const c of browser?.contexts()??[])for(const p of c.pages())try{await p.screenshot({path:`${out}/failure-${results.length}-${++i}.png`,fullPage:true});}catch{}console.error('FAIL '+name+': '+String(e.message).slice(0,1600));}
 finally{writeFileSync(out+'/results.json',JSON.stringify({results,pageErrors},null,2));}
}
const build=spawnSync('npm',['run','build'],{env,encoding:'utf8',maxBuffer:30e6});
writeFileSync('diagnostics/focus-build.log',build.stdout+'\n'+build.stderr);assert.equal(build.status,0,'Production build failed');
try{
 server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','3000'],{env,stdio:['ignore',openSync('diagnostics/focus-server.log','w'),openSync('diagnostics/focus-server-errors.log','w')]});
 for(let i=0;i<60;i++){try{if((await fetch(app+'/login')).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));if(i===59)throw Error('Server unavailable');}
 browser=await chromium.launch({headless:true});
 async function session(role,locale='en',width=1440){
  const c=await browser.newContext({viewport:{width,height:1000}});
  await c.addCookies([{name:'snacky_os_language',value:locale,url:app}]);
  const p=await c.newPage();p.setDefaultTimeout(15000);p.setDefaultNavigationTimeout(30000);
  p.on('pageerror',e=>pageErrors.push(e.message));
  await p.goto(app+'/login');await p.locator('input[name=email]').fill(accounts[role].email);await p.locator('input[name=password]').fill(password);
  await Promise.all([p.waitForURL(u=>!u.pathname.startsWith('/login')),p.locator('form button[type=submit]').click()]);
  return p;
 }
 const owner=await session('owner'),crm=await session('crm'),operator=await session('operator');
 const go=async(p,query='')=>{
  const search=new URLSearchParams(query);
  if(!search.has('q'))search.set('q',fixtureMarker);
  await p.goto(app+'/locations-pipeline?'+search);
  await p.locator('#crm-leads').waitFor();
 };
 const table=p=>p.locator('#crm-leads table');
 await check('real desktop table, six data columns plus manager selection and original permission-checked data',async()=>{
  await go(owner);assert.equal(await table(owner).isVisible(),true);
  assert.equal(await table(owner).locator('thead th').count(),7);assert.equal(await table(owner).locator('tbody tr').count(),40);
  assert.equal((await rpc('owner')).total,46);assert.match(await owner.locator('#crm-leads').innerText(),/1–40 \/ 46/);
  assert.match(await table(owner).innerText(),/Contact|Assigned to/);assert.equal(await owner.locator('a[rel=next]').count(),1);
 });
 await check('CRM sees shared leads, cannot see other employees private leads, operator stays excluded',async()=>{
  await go(crm);assert.equal((await rpc('crm')).total,45);assert.doesNotMatch(await table(crm).innerText(),/Private other-employee fixture/);
  await go(crm,'?q=Private+other-employee+fixture');assert.match(await crm.locator('#crm-leads').innerText(),/No matching leads/);
  assert.ok((await accounts.crm.client.rpc('snacky_crm_workspace_v1',{p_section:'lead',p_id:privateLead.id})).error);
  await operator.goto(app+'/locations-pipeline');await operator.waitForURL(/\/unauthorized/);
 });
 await check('search applies to all pages and real form stage and employee filters',async()=>{
  await go(owner);await owner.getByRole('searchbox',{name:'Search',exact:true}).fill('Zebra');
  await owner.getByRole('button',{name:'Apply',exact:true}).click();await owner.waitForURL(u=>u.searchParams.get('q')==='Zebra');
  await table(owner).getByRole('link',{name:'Zebra final-page target',exact:true}).waitFor();assert.equal(await table(owner).locator('tbody tr').count(),1);
  await go(owner);await owner.getByRole('combobox',{name:'Stage',exact:true}).selectOption('negotiating');await owner.getByRole('button',{name:'Apply',exact:true}).click();
  await owner.waitForURL(u=>u.searchParams.get('status')==='negotiating');await table(owner).getByText('Negotiation',{exact:true}).waitFor();assert.equal(await table(owner).locator('tbody tr').count(),1);
  await go(owner);await owner.getByRole('combobox',{name:'Assigned to',exact:true}).selectOption(accounts.crm.member);
  await owner.getByRole('button',{name:'Apply',exact:true}).click();await owner.waitForURL(u=>u.searchParams.get('assigned_to')===accounts.crm.member);
  await table(owner).getByRole('link',{name:leads[0].place_name,exact:true}).waitFor();assert.equal(await table(owner).locator('tbody tr').count(),5);
 });
 await check('quick mine and overdue filters preserve their meaning',async()=>{
  await go(crm);await crm.getByRole('link',{name:'Assigned to me',exact:true}).click();await crm.waitForURL(u=>u.searchParams.get('scope')==='mine');
  await table(crm).getByRole('link',{name:leads[0].place_name,exact:true}).waitFor();assert.equal(await table(crm).locator('tbody tr').count(),5);
  await crm.getByRole('link',{name:'Overdue follow-ups',exact:true}).click();await crm.waitForURL(u=>u.searchParams.get('window')==='overdue');
  await table(crm).getByText('Overdue',{exact:true}).waitFor();assert.equal(await table(crm).locator('tbody tr').count(),1);
 });
 await check('pagination, contact links and archived/practice filters remain usable',async()=>{
  await go(owner);const first=await table(owner).locator('tbody th a').evaluateAll(a=>a.map(x=>x.href));
  const nextHref=await owner.locator('a[rel=next]').getAttribute('href');assert.ok(nextHref);
  const nextUrl=new URL(nextHref,app);assert.equal(nextUrl.searchParams.get('offset'),'40');
  await owner.goto(nextUrl.toString());await owner.locator('#crm-leads').getByText('41–46 / 46',{exact:true}).waitFor();
  const second=await table(owner).locator('tbody th a').evaluateAll(a=>a.map(x=>x.href));assert.equal(second.length,6);assert.equal(second.some(x=>first.includes(x)),false);
  assert.equal(await table(owner).locator('a[href="tel:+218911234567"]').count(),6);assert.equal(await table(owner).locator('a[href="https://wa.me/218911234567"]').count(),6);
  await go(owner,'?archived=true&practice=true');assert.equal((await rpc('owner','lead',{archived:'true',practice:'true'})).total,48);
  assert.equal(await owner.getByRole('checkbox',{name:'Include archived',exact:true}).isChecked(),true);assert.equal(await owner.getByRole('checkbox',{name:'Include practice',exact:true}).isChecked(),true);
 });
 await check('opening and assigning a lead uses the native edit form and persists after returning',async()=>{
  await go(owner,'?q=Zebra');await table(owner).getByRole('link',{name:'Zebra final-page target',exact:true}).click();await owner.waitForURL(u=>u.pathname.endsWith(leads[44].id));
  await owner.getByText('Edit record',{exact:true}).click();
  const responsible=owner.getByRole('combobox',{name:'Responsible employee',exact:true});
  await responsible.selectOption(accounts.crm.member);await owner.getByRole('textbox',{name:'Next action',exact:true}).fill('First assigned call — real test save');
  const form=responsible.locator('xpath=ancestor::form');
  const response=owner.waitForResponse(r=>r.url().endsWith('/api/crm/command')&&r.request().method()==='POST'&&r.request().postDataJSON()?.recordId===leads[44].id);
  await form.getByRole('button',{name:'Save changes',exact:true}).click();
  const saved=await response;assert.equal(saved.status(),200);const receipt=await saved.json();assert.equal(receipt.ok,true);assert.equal(receipt.id,leads[44].id);
  const actual=(await rpc('owner','lead',{},leads[44].id)).record;assert.equal(actual.assigned_to,accounts.crm.member);assert.equal(actual.next_action,'First assigned call — real test save');
  await go(crm,'?scope=mine&q=Zebra');await table(crm).getByText('First assigned call — real test save',{exact:true}).waitFor();
 });

 let focusRequest;
 const focusIds=[leads[40].id,leads[41].id,leads[42].id];
 await check('name-only creation is valid; contacts can be filled later without invented information',async()=>{
  await owner.goto(app+'/locations-pipeline/new');
  await owner.locator('input[name=place_name]').fill('Name-only research acceptance');
  const form=owner.locator('input[name=place_name]').locator('xpath=ancestor::form');
  const response=owner.waitForResponse(r=>r.url().endsWith('/api/crm/command')&&r.request().postDataJSON()?.action==='lead.save');
  await form.getByRole('button',{name:'Add record',exact:true}).click();
  const reply=await (await response).json();assert.equal(reply.ok,true);
  const fresh=await rpc('owner','lead',{},reply.id);assert.equal(fresh.record.title,'Name-only research acceptance');
  assert.equal(fresh.record.data.contact_phone??'','');assert.equal(fresh.record.data.contact_person_name??'','');
  await go(owner,'q=Name-only research acceptance');assert.match(await table(owner).innerText(),/Contact details needed/);
 });
 await check('bulk focus commits exactly selected places, survives lost response and reload, and creates no duplicate tasks',async()=>{
  await go(owner,'q=Training place 4');
  for(const n of [40,41,42])await table(owner).getByRole('checkbox',{name:'Select — '+leads[n].place_name,exact:true}).check();
  await owner.getByRole('combobox',{name:'Assign to employee',exact:true}).selectOption(accounts.crm.member);
  await owner.getByPlaceholder('Research contact details and report back',{exact:true}).fill('Confirm contact details and report the next step');
  let actualReply;
  await owner.route('**/api/crm/lead-focus',async route=>{
   focusRequest=route.request().postDataJSON();
   const response=await route.fetch();actualReply=await response.json();
   if(actualReply.ok===true)await route.abort('failed');else await route.fulfill({response});
  },{times:1});
  const lostResponse=owner.waitForEvent('requestfailed',{predicate:r=>r.url().endsWith('/api/crm/lead-focus')&&r.method()==='POST'});
  owner.once('dialog',d=>d.accept());
  await owner.getByRole('button',{name:'Assign & set focus',exact:true}).click();
  assert.deepEqual((await lostResponse).postDataJSON(),focusRequest);
  assert.equal(actualReply.ok,true);assert.equal(actualReply.count,3);
  await owner.getByText('A save is awaiting confirmation. Retry the same request before changing the selection.',{exact:true}).waitFor();
  await owner.getByRole('button',{name:'Retry saved request',exact:true}).waitFor();
  const stored=await owner.evaluate(key=>sessionStorage.getItem(key),'snacky:lead-focus:v1:'+accounts.owner.id);
  assert.deepEqual(JSON.parse(stored),focusRequest);
  const before=sql("select jsonb_build_object('focus',(select count(*) from crm_lead_private.focus),'receipts',(select count(*) from crm_lead_private.receipts),'tasks',(select count(*) from public.crm_tasks))::text");
  await owner.reload();await owner.getByRole('button',{name:'Retry saved request',exact:true}).waitFor();
  const response=owner.waitForResponse(r=>r.url().endsWith('/api/crm/lead-focus'));
  await owner.getByRole('button',{name:'Retry saved request',exact:true}).click();const saved=await response;
  assert.deepEqual(saved.request().postDataJSON(),focusRequest);assert.equal((await saved.json()).ok,true);
  assert.equal(sql("select jsonb_build_object('focus',(select count(*) from crm_lead_private.focus),'receipts',(select count(*) from crm_lead_private.receipts),'tasks',(select count(*) from public.crm_tasks))::text"),before);
  const full=await rpc('owner');assert.deepEqual(new Set(full.rows.slice(0,3).map(x=>x.id)),new Set(focusIds));
  for(const lead of full.rows.slice(0,3)){assert.equal(lead.focused,true);assert.equal(lead.assigned_to,accounts.crm.member);assert.equal(lead.next_action,'Confirm contact details and report the next step');assert.equal(lead.due_date,today);}
  await go(crm,'scope=mine&focus=active');assert.equal(await table(crm).locator('tbody tr').count(),3);assert.equal(await crm.getByRole('button',{name:'Assign & set focus',exact:true}).count(),0);
  await crm.goto(app+'/my-work');await crm.getByRole('heading',{name:'Your focused places',exact:true}).waitFor();
 });
 await check('pending bulk command recovers when reassignment empties the filtered list',async()=>{
  await go(owner,'q=Training place 43&scope=mine');
  await table(owner).getByRole('checkbox',{name:'Select — '+leads[43].place_name,exact:true}).check();
  await owner.getByRole('combobox',{name:'Assign to employee',exact:true}).selectOption(accounts.crm.member);
  let request,reply;
  await owner.route('**/api/crm/lead-focus',async route=>{
   request=route.request().postDataJSON();const response=await route.fetch();reply=await response.json();
   if(reply.ok)await route.abort('failed');else await route.fulfill({response});
  },{times:1});
  try{
   const lostResponse=owner.waitForEvent('requestfailed',{predicate:r=>r.url().endsWith('/api/crm/lead-focus')&&r.method()==='POST'});
   owner.once('dialog',d=>d.accept());await owner.getByRole('button',{name:'Assign & set focus',exact:true}).click();
   assert.deepEqual((await lostResponse).postDataJSON(),request);
   assert.equal(reply.ok,true);assert.equal((await rpc('owner','lead',{q:'Training place 43',scope:'mine'})).total,0);
   // A background refresh can remount the now-empty list before the transient
   // catch message is painted. The persisted command and retry are the contract.
   await owner.getByText('A save is awaiting confirmation. Retry the same request before changing the selection.',{exact:true}).waitFor();
   await owner.getByRole('button',{name:'Retry saved request',exact:true}).waitFor();
   const stored=await owner.evaluate(key=>sessionStorage.getItem(key),'snacky:lead-focus:v1:'+accounts.owner.id);
   assert.deepEqual(JSON.parse(stored),request);
   const count=sql("select count(*) from crm_lead_private.receipts");
   await owner.reload();await owner.getByRole('heading',{name:'No matching leads',exact:true}).waitFor();
   const response=owner.waitForResponse(r=>r.url().endsWith('/api/crm/lead-focus')&&r.request().method()==='POST');
   await owner.getByRole('button',{name:'Retry saved request',exact:true}).click();const saved=await response;
   assert.deepEqual(saved.request().postDataJSON(),request);assert.equal((await saved.json()).ok,true);
   assert.equal(sql("select count(*) from crm_lead_private.receipts"),count);
  }finally{
   // Keep a failed recovery assertion from contaminating the separate expiry
   // scenario. The original assertion still fails this suite; it is not skipped.
   const focused=(await rpc('owner','lead',{q:'Training place 43'})).rows[0];
   if(focused?.focused){
    const cleared=await accounts.owner.client.rpc('snacky_crm_lead_focus_command_v1',{p_request_id:randomUUID(),p_action:'clear',p_items:[{id:focused.id,version:focused.data.version,focus_revision:focused.focus_revision}]});assert.ifError(cleared.error);
   }
  }
 });
 await check('employee fills the assigned research record and logs an introduction in original activity history',async()=>{
  const id=leads[40].id;
  await crm.goto(app+'/locations-pipeline/'+id);await crm.getByText('Edit record',{exact:true}).click();
  const input=crm.locator('input[name=contact_person_name]');await input.fill('New decision-maker');
  const form=input.locator('xpath=ancestor::form'),response=crm.waitForResponse(r=>r.url().endsWith('/api/crm/command')&&r.request().postDataJSON()?.recordId===id);
  await form.getByRole('button',{name:'Save changes',exact:true}).click();assert.equal((await(await response).json()).ok,true);
  const note=await accounts.crm.client.rpc('snacky_crm_command_v1',{p_command_id:randomUUID(),p_action:'note.add',p_id:id,p_payload:{kind:'lead',activity_type:'note',summary:'Synthetic training introduction recorded; decision-maker details confirmed.'}});assert.ifError(note.error);
  const verified=await rpc('crm','lead',{},id);assert.equal(verified.record.data.contact_person_name,'New decision-maker');assert.ok(verified.activities.some(a=>a.summary.includes('training introduction recorded')));
 });
 const arabic=await session('owner','ar',390),audits=[];
 await check('actual Arabic mobile and English desktop layouts, keyboard focus and scoped accessibility',async()=>{
  for(const [label,p,width] of [['leads-en-1440',owner,1440],['leads-en-1024',owner,1024],['leads-ar-390',arabic,390],['leads-ar-320',arabic,320]]){
   await p.setViewportSize({width,height:950});await go(p);
   // FocusList replaces the SSR table once during hydration. Wait for its
   // manager-only controls before testing keyboard focus on the live table.
   await p.getByRole('region',{name:label.includes('-ar-')?'تحديد تركيز الجهات':'Set lead focus',exact:true}).waitFor();
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Page overflow: '+label);
   if(width<768){
    const selector=p.locator('details[data-module-menu]:visible');
    assert.equal(await selector.count(),1,'One mobile section selector: '+label);
    await selector.locator(':scope > summary').click();
    for(const href of ['/my-work','/issues','/locations-pipeline','/follow-ups']){
      assert.equal(await selector.locator('a[href="'+href+'"]').isVisible(),true,'Missing daily destination '+href);
    }
    await selector.locator(':scope > summary').click();
    assert.equal(await selector.getAttribute('open'),null);
    assert.equal(await p.locator('[role="tablist"]').first().isVisible(),false);
   }else{
    assert.equal(await p.locator('details[data-module-menu][class*="md:hidden"]').isVisible(),false);
    assert.ok(await p.locator('[role="tablist"]').first().isVisible(),'Desktop section tabs: '+label);
   }
   if(width<768){assert.equal(await table(p).isVisible(),false);assert.equal(await p.locator('#crm-leads ol').isVisible(),true);assert.equal(await p.locator('#crm-leads').getAttribute('dir'),'rtl');}
   else{assert.equal(await table(p).isVisible(),true);await p.getByRole('region',{name:/Leads and visits table/}).focus();assert.equal(await p.getByRole('region',{name:/Leads and visits table/}).evaluate(el=>el===document.activeElement),true,'Hydrated table must retain keyboard focus: '+label);}
   await p.evaluate(()=>{window.scrollTo(0,0);document.querySelector('main')?.scrollTo(0,0);});
   await p.screenshot({path:`${out}/${label}.png`,fullPage:false});
   const scan=await new AxeBuilder({page:p}).include('#crm-leads').analyze();audits.push({label,violations:scan.violations});
  }
  await arabic.setViewportSize({width:320,height:950});await go(arabic,'q=Training place 40');
  await arabic.locator('#crm-leads ol').getByRole('checkbox').first().check();
  await arabic.getByRole('combobox',{name:'إسناد إلى الموظف',exact:true}).selectOption(accounts.crm.member);
  const controls=arabic.getByRole('region',{name:'تحديد تركيز الجهات',exact:true});
  await controls.scrollIntoViewIfNeeded();
  assert.ok(await arabic.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Focus form mobile overflow');
  await arabic.screenshot({path:out+'/focus-selection-ar-320.png',fullPage:false});
  const formScan=await new AxeBuilder({page:arabic}).include('#crm-leads').analyze();audits.push({label:'focus-selection-ar-320',violations:formScan.violations});
  writeFileSync(out+'/accessibility.json',JSON.stringify(audits,null,2));assert.equal(audits.flatMap(a=>a.violations).length,0);
 });

 await check('expired focus and installed/declined outcomes remain recorded but leave active prospecting',async()=>{
  const id=leads[40].id;
  sql(`update crm_lead_private.focus set starts_on=current_date-7,ends_on=current_date-1 where lead_id='${id}'`);
  assert.equal((await rpc('crm','lead',{scope:'mine',focus:'active'})).total,2);
  assert.equal((await rpc('crm','lead',{},id)).record.assigned_to,accounts.crm.member);
  async function native(id,changes){const current=await rpc('owner','lead',{},id);const r=await accounts.owner.client.rpc('snacky_crm_command_v1',{p_command_id:randomUUID(),p_action:'lead.save',p_id:id,p_payload:{version:current.record.data.version,...changes}});assert.ifError(r.error);}
  await native(leads[41].id,{status:'accepted'});
  assert.equal((await rpc('owner','lead',{group:'agreed'})).total,1);
  const location=await accounts.owner.client.rpc('snacky_crm_command_v1',{p_command_id:randomUUID(),p_action:'lead.convert',p_id:leads[41].id,p_payload:{existing_location_id:null}});assert.ifError(location.error);
  assert.equal((await rpc('owner','lead',{group:'installed'})).total,0,'Linking a location is not proof of installation');
  await native(leads[41].id,{status:'machine_placed'});await native(leads[42].id,{status:'rejected'});
  assert.equal((await rpc('owner','lead',{group:'installed'})).total,1);assert.equal((await rpc('owner','lead',{group:'declined'})).total,1);
  assert.equal((await rpc('crm','lead',{focus:'active',scope:'mine'})).total,0);
  await go(owner,'group=installed');assert.match(await table(owner).innerText(),/Installed \/ operating/);
  await go(owner,'group=declined');assert.match(await table(owner).innerText(),/Declined/);
 });
 await check('existing routes, inventory and financial records untouched',async()=>assert.equal(ledger(),baseline));
 assert.deepEqual(pageErrors,[]);
 assert.equal(results.filter(r=>r.status!=='passed').length,0,'Every browser acceptance scenario must pass; see results.json');
}finally{
 await browser?.close();server?.kill('SIGTERM');
 if(server)await new Promise(r=>{server.once('exit',r);setTimeout(r,2000);});
 writeFileSync(out+'/results.json',JSON.stringify({results,pageErrors},null,2));
}
