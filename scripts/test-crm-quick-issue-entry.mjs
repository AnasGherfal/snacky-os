import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as authz from '../src/lib/authz.ts';
const read=p=>fs.readFileSync(p,'utf8');
const jsx=(type,props)=>({type,props});
function load(path,imports,env={}){const exports={};vm.runInNewContext(ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{exports,process:{env:Object.freeze({...env})},require(k){assert.ok(k in imports,k);return imports[k];}});return exports;}
function* nodes(n){if(Array.isArray(n)){for(const x of n)yield*nodes(x);}else if(n&&typeof n==='object'){yield n;yield*nodes(n.props?.children);}}
async function banner(role,ar=false,active=true,roles=[role]){const component=load('src/components/CrmQuickIssueAction.tsx',{'react/jsx-runtime':{jsx,jsxs:jsx},'next/link':{default:'a'},'@/lib/auth':{getCurrentProfile:async()=>role?{id:'test',role,roles,active_status:active?'active':'inactive'}:null},'@/lib/authz':authz,'@/lib/i18n/server':{getServerI18n:async()=>({locale:ar?'ar':'en'})}});return component.CrmQuickIssueAction();}
test('CRM and management have a prominent native quick-issue action in both languages',async()=>{for(const role of ['crm','owner','admin','supervisor'])for(const ar of [false,true]){const tree=await banner(role,ar);assert.equal(tree.props.dir,ar?'rtl':'ltr');const link=[...nodes(tree)].find(x=>x.props?.href==='/issues/new');assert.ok(link);assert.equal(link.props.children,ar?'+ بلاغ سريع':'+ Quick issue');assert.equal(authz.canAccessPath({id:'test',role,roles:[role]},'/issues/new'),true);}});
test('pure operators, investors, warehouse, finance, inactive and anonymous profiles gain no intake action',async()=>{for(const role of ['operator','warehouse','purchasing','finance','investor','viewer',null])assert.equal(await banner(role),null);assert.equal(await banner('crm',false,false),null);assert.ok(await banner('operator',false,true,['operator','crm']));});
test('intake is before summary readers and their loading cannot swallow its location',async()=>{
  for(const enabled of [false,true]){
    const Page=load('src/app/my-work/page.tsx',{'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},react:{Suspense:'suspense'},'next/link':{default:'a'},'@/lib/auth':{getCurrentProfile:async()=>({id:'test',role:'crm',roles:['crm'],active_status:'active'})},'@/lib/authz':authz,'@/lib/i18n/server':{getServerI18n:async()=>({locale:'en'})},'@/components/CrmQuickIssueAction':{CrmQuickIssueAction:'quick'},'@/components/CrmWorkspace':{CrmWorkspace:'workspace'},'@/components/CrmLeadFocusOverview':{CrmLeadFocusOverview:'focus'},'@/components/CrmRelationshipOverview':{CrmRelationshipOverview:'relationships'},'@/components/CrmNotesSummary':{CrmNotesSummary:'notes'}}, {SNACKY_OPS_DESK:enabled?'1':'0'}).default;
    const tree=await Page({searchParams:Promise.resolve({})});
    const children=tree.props.children;
    assert.equal(children[0].type,'quick');
    const desk=children[2], work=children[3], locations=children[4];
    assert.equal(enabled?children[1]?.props?.href:'/issues#monitor','/issues#monitor');
    if(!enabled)assert.equal(children[1],null);
    assert.equal(desk.type,'section');
    assert.equal(work.type,'suspense');
    assert.equal(work.props.children.type,'workspace');
    assert.equal(work.props.children.props.priorityContent.type,'suspense');
    assert.equal(locations.type,'section');
    assert.equal(locations.props.children.type,'suspense');
    assert.equal(locations.props.children.props.children.type,'relationships');
  }
});
test('quick issue remains prominent on My Work while secondary CRM tabs are simplified',()=>{const s=read('src/components/module-tabs-config.ts');const block=s.slice(s.indexOf('const crmTabs:'),s.indexOf('const financeTabs:'));assert.match(block,/href: "\/my-work"/);assert.match(block,/href: "\/issues"/);assert.match(block,/href: "\/issues\/new"/);for(const path of ['/locations-pipeline','/issues','/relationships','/contacts','/follow-ups'])assert.ok(block.includes(`href: "${path}"`));assert.equal(block.includes('href: "/my-work/search"'),false);assert.equal(block.includes('href: "/my-work/notes"'),false);});
test('banner is navigation only; native five-field issue form and permissions remain authoritative',()=>{const s=read('src/components/CrmQuickIssueAction.tsx');assert.doesNotMatch(s,/\.rpc\(|\.insert\(|\.update\(|service_role|SUPABASE_SERVICE/);const forms=read('src/components/CrmRecordForms.tsx');for(const name of ['customer_phone','location_id','issue_type','description','amount_involved_lyd'])assert.ok(forms.includes(`f('${name}'`));});

// Tailwind v4 utilities and components must outrank inherited anchor defaults.
test('anchor defaults stay in the base layer so filled links keep explicit contrast',()=>{
  const css=read('src/app/globals.css');
  const layered=/@layer\s+base\s*\{\s*a\s*\{\s*color:\s*inherit;\s*text-decoration:\s*none;\s*\}\s*\}/;
  assert.match(css,layered);
  assert.doesNotMatch(css.replace(layered,''),/(?:^|\n)\s*a\s*\{[^}]*color:\s*inherit/);
});
test('customer relations desk uses a light readable surface and standard button hierarchy',()=>{
  const page=read('src/app/my-work/page.tsx');
  assert.match(page,/surface-card text-slate-950/);
  assert.doesNotMatch(page,/bg-emerald-950 p-4 text-white/);
  assert.match(page,/className="btn-primary text-center" href="#crm-work-queue"/);
  for(const href of ['/issues','/locations-pipeline','/relationships','/relationships/obligations','/my-work/notes'])assert.ok(page.includes('className="btn-secondary text-center" href="'+href+'"'),href);
  assert.match(page,/bg-amber-100[^"]*text-amber-950/);
  const quick=read('src/components/CrmQuickIssueAction.tsx');
  assert.match(quick,/bg-rose-700[^"]*text-white/);
  assert.match(quick,/bg-emerald-800[^"]*text-white/);
});
