import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {qaSmokeReadiness,localQaUrl,classifyQaPage} from "./lib/qa-smoke-safety.mjs";
const env={SNACKY_SMOKE_LOCAL_QA:"1",NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:54321",NEXT_PUBLIC_SUPABASE_ANON_KEY:"fake-local-anon",SUPABASE_SERVICE_ROLE_KEY:"fake-local-service"};
test("authenticated QA requires explicit local opt-in and refuses remote database or app",()=>{
 assert.equal(qaSmokeReadiness(env).run,true);
 assert.equal(qaSmokeReadiness({...env,SNACKY_SMOKE_LOCAL_QA:"0"}).run,false);
 assert.equal(qaSmokeReadiness({...env,SNACKY_SMOKE_LOCAL_QA:"0",SNACKY_SMOKE_REQUIRED:"1"}).fail,true);
 for(const url of ["https://example.supabase.co","https://snacky-os-staging-staging.up.railway.app","http://localhost.evil.test","http://user:pass@localhost:3001","file:///tmp","http://localhost:3001/path"]) {
  assert.equal(localQaUrl(url),false);
  assert.equal(qaSmokeReadiness({...env,NEXT_PUBLIC_SUPABASE_URL:url}).fail,true);
  assert.equal(qaSmokeReadiness({...env,SNACKY_SMOKE_BASE_URL:url}).fail,true);
 }
 assert.equal(qaSmokeReadiness({...env,SUPABASE_SERVICE_ROLE_KEY:""}).fail,true);
});
test("smoke cannot pass a redirect to login, unauthorized, a 404 or a server crash as successful rendering",()=>{
 assert.equal(classifyQaPage({status:200,body:"Snacky OS"},"allowed"),true);
 for(const status of [301,303,307,308,401,403,404,500,503])assert.equal(classifyQaPage({status},"allowed"),false);
 assert.equal(classifyQaPage({status:200,body:"Application error: a server-side exception"},"allowed"),false);
 assert.equal(classifyQaPage({status:200,location:"/unauthorized"},"allowed"),false);
 assert.equal(classifyQaPage({status:307,location:"/unauthorized"},"denied"),true);
 assert.equal(classifyQaPage({status:307,location:"/login"},"denied"),false);
 assert.equal(classifyQaPage({status:307,location:"http://localhost:3002/unauthorized"},"denied","http://localhost:3002"),true);
 assert.equal(classifyQaPage({status:307,location:"https://external.example/unauthorized"},"denied"),false);
 assert.equal(classifyQaPage({status:200,body:"NEXT_REDIRECT;replace;/unauthorized;307;"},"allowed"),false);
});
test("release workflow runs for PR and master and verifies typecheck plus actual build",()=>{
 const workflow=fs.readFileSync(".github/workflows/release-readiness.yml","utf8");
 const smoke=fs.readFileSync("scripts/smoke-authenticated-pages.mjs","utf8");
 assert.match(workflow,/pull_request:/);
 assert.match(workflow,/push:/);
 assert.match(workflow,/npm run typecheck/);
 assert.match(workflow,/npm run build/);
 assert.doesNotMatch(workflow,/secrets\./);
 assert.match(smoke,/qaSmokeReadiness\(process.env\)/);
 assert.match(smoke,/redirect: "manual"/);
 assert.match(smoke,/created.authUserIds.push\(authUser.user.id\)/);
 assert.match(smoke,/assert.deepEqual\(cleanupErrors,\[\]/);
 assert.match(smoke,/assertPageDenied\("\/finance",operator.cookie\)/);
});
