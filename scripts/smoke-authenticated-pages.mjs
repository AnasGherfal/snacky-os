import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { qaSmokeReadiness, classifyQaPage } from "./lib/qa-smoke-safety.mjs";

function loadEnvFile(path) {
  try {
    const rows = readFileSync(path, "utf8").split(/\r?\n/);
    for (const row of rows) {
      const trimmed = row.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const index = trimmed.indexOf("=");
      if (index === -1) continue;
      const key = trimmed.slice(0, index);
      const value = trimmed.slice(index + 1);
      if (!process.env[key]) process.env[key] = value;
    }
  } catch {
    // CI can provide env vars directly.
  }
}

loadEnvFile(".env.local");

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const baseUrl = process.env.SNACKY_SMOKE_BASE_URL ?? "http://127.0.0.1:3001";
const readiness = qaSmokeReadiness(process.env);
if (readiness.fail) throw Error(readiness.reason);

function supabaseClient(key) {
  return createClient(supabaseUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function createQaUser({ service, email, password, role, roles, created }) {
  const { data: authUser, error: authError } = await service.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(authError);
  assert.ok(authUser.user?.id);
  created.authUserIds.push(authUser.user.id);

  const { data: teamMember, error: teamError } = await service
    .from("team_members")
    .insert({
      full_name: `Smoke ${role}`,
      email,
      role,
      roles,
      active: true,
      auth_user_id: authUser.user.id,
      can_add_products: roles.includes("warehouse") || roles.includes("owner") || roles.includes("admin"),
    })
    .select("id")
    .single();
  assert.ifError(teamError);
  assert.ok(teamMember?.id);
  created.teamMemberIds.push(teamMember.id);

  const { error: profileError } = await service.from("profiles").insert({
    id: authUser.user.id,
    full_name: `Smoke ${role}`,
    email,
    role,
    roles,
    active_status: "active",
    team_member_id: teamMember.id,
    can_add_products: roles.includes("warehouse") || roles.includes("owner") || roles.includes("admin"),
  });
  assert.ifError(profileError);

  const authClient = supabaseClient(anonKey);
  const { data: sessionData, error: signInError } = await authClient.auth.signInWithPassword({ email, password });
  assert.ifError(signInError);
  assert.ok(sessionData.session?.access_token);
  assert.ok(sessionData.session?.refresh_token);

  return {
    authUserId: authUser.user.id,
    teamMemberId: teamMember.id,
    cookie: [
      `snacky-auth-access-token=${sessionData.session.access_token}`,
      `snacky-auth-refresh-token=${sessionData.session.refresh_token}`,
    ].join("; "),
  };
}

async function fetchPage(path, cookie) {
  return fetch(new URL(path, baseUrl), {
    redirect: "manual",
    headers: { cookie },
    signal: AbortSignal.timeout(30000),
  });
}

async function assertPageOk(path, cookie) {
  const response = await fetchPage(path, cookie);
  const body = await response.text();
  assert.ok(classifyQaPage({status:response.status,location:response.headers.get("location"),body},"allowed"), `${path}: expected 200 and no redirect/crash; got ${response.status}`);
}
async function assertPageDenied(path,cookie){
  const response=await fetchPage(path,cookie);
  assert.ok(classifyQaPage({status:response.status,location:response.headers.get("location")},"denied",baseUrl),`${path}: expected unauthorized redirect; got ${response.status}`);
}

test("authenticated high-risk pages render without crash and denied roles are redirected", {skip:readiness.run?false:readiness.reason}, async () => {
  const service = supabaseClient(serviceRoleKey);
  const id = randomUUID().slice(0, 8);
  const password = `Smoke-${id}-pass-12345`;
  const created = { authUserIds: [], teamMemberIds: [] };

  try {
    const owner = await createQaUser({
      service,
      created,
      email: `smoke-owner-${id}@snacky.test`,
      password,
      role: "owner",
      roles: ["owner"],
    });

    const warehouse = await createQaUser({
      service,
      created,
      email: `smoke-warehouse-${id}@snacky.test`,
      password,
      role: "warehouse",
      roles: ["operator", "warehouse"],
    });

    const operator = await createQaUser({
      service,
      created,
      email: `smoke-operator-${id}@snacky.test`,
      password,
      role: "operator",
      roles: ["operator"],
    });

    const viewer = await createQaUser({
      service,
      created,
      email: `smoke-viewer-${id}@snacky.test`,
      password,
      role: "viewer",
      roles: ["viewer"],
    });

    const crm=await createQaUser({service,created,email:`smoke-crm-${id}@snacky.test`,password,role:"crm",roles:["crm"]});

    for (const path of [
      "/dashboard",
      "/inventory",
      "/inventory/movements",
      "/inventory/stocktake",
      "/inventory-dashboard",
      "/products",
      "/products/new",
      "/products-dashboard",
      "/restock-priority",
      "/purchases",
      "/purchases/new",
      "/routes",
      "/routes/new",
      "/machines",
      "/machines/status",
      "/machines/maintenance",
      "/machines-dashboard",
      "/locations",
      "/suppliers",
      "/cash-collections",
      "/cash-handling",
      "/my-work",
      "/issues",
      "/relationships/obligations",
      "/locations-pipeline",
      "/finance",
      "/finance/rent",
      "/finance/transactions",
      "/finance/import",
      "/finance/import/review",
      "/reports",
      "/sales",
      "/vms-import",
      "/vms-import/sources",
    ]) {
      await assertPageOk(path, owner.cookie);
    }

    for (const path of ["/inventory", "/inventory/stocktake", "/storage-locations", "/purchases/new", "/products/new"]) {
      await assertPageOk(path, warehouse.cookie);
    }

    for (const path of ["/operator", "/operator/routes"]) {
      await assertPageOk(path, operator.cookie);
    }

    for(const path of ["/my-work","/issues","/locations-pipeline","/relationships"])await assertPageOk(path,crm.cookie);
    for(const path of ["/inventory","/finance","/routes"])await assertPageDenied(path,viewer.cookie);
    for(const path of ["/finance","/inventory","/machines"])await assertPageDenied(path,crm.cookie);
    await assertPageDenied("/inventory/movements/new",warehouse.cookie);
    await assertPageDenied("/finance",operator.cookie);
  } finally {
    const cleanupErrors=[];
    if (created.authUserIds.length) {const {error}=await service.from("profiles").delete().in("id",created.authUserIds);if(error)cleanupErrors.push("profiles");}
    if (created.teamMemberIds.length) {const {error}=await service.from("team_members").delete().in("id",created.teamMemberIds);if(error)cleanupErrors.push("team_members");}
    for (const authUserId of created.authUserIds) {const {error}=await service.auth.admin.deleteUser(authUserId);if(error)cleanupErrors.push("auth user");}
    assert.deepEqual(cleanupErrors,[],"Local QA cleanup failed; inspect the disposable database.");
  }
});
