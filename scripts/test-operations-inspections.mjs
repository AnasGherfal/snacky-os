import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { hasAnyRole } from "../src/lib/authz.ts";
const js = ts.transpileModule(
  readFileSync("src/app/api/operator/routes/[id]/inspections/route.ts", "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
async function call(role, assigned = true, active = true) {
  const filters = [];
  const db = {
    from(name) {
      const records =
        name === "route_stops"
          ? assigned
            ? [{ machine_id: "m" }]
            : []
          : [
              {
                id: "t",
                issue_id: "i",
                priority: "high",
                notes: "Pack validator",
                issues: {
                  machine_id: "m",
                  machines: { name: "Test" },
                  customer_phone: "private",
                },
                cost: 99,
              },
            ];
      const q = new Proxy(
        { data: records, error: null },
        {
          get(obj, key) {
            if (key === "then") return undefined;
            if (key in obj) return obj[key];
            return (...args) => {
              filters.push([name, key, ...args]);
              return q;
            };
          },
        },
      );
      return q;
    },
  };
  const exports = {};
  vm.runInNewContext(js, {
    exports,
    Response,
    process: { env: { SNACKY_OPS_DESK: "1" } },
    require: () => ({
      hasAnyRole,
      getCurrentProfile: async () => ({
        team_member_id: "member",
        role,
        roles: [role],
        active_status: active ? "active" : "inactive",
      }),
      getSupabaseAdminClient: () => db,
    }),
  });
  const response = await exports.GET(null, {
    params: Promise.resolve({ id: "r" }),
  });
  return { response, filters };
}
test("CRM, viewer, investor and inactive accounts cannot fetch route inspections", async () => {
  for (const role of ["crm", "viewer", "investor", "operator"]) {
    const { response, filters } = await call(role, true, role !== "operator");
    assert.equal(response.status, 403);
    assert.equal(filters.length, 0);
  }
});
test("visit requires the same route owner, machine and assigned operator, no customer or financial fields", async () => {
  const { response, filters } = await call("operator");
  const rows = await response.json();
  assert.deepEqual(rows, [
    {
      id: "t",
      issue: "i",
      name: "Test",
      machine: "m",
      priority: "high",
      notes: "Pack validator",
    },
  ]);
  for (const [field, value] of [
    ["route_id", "r"],
    ["routes.operator_id", "member"],
    ["assigned_to", "member"],
    ["task_type", "field_action"],
  ])
    assert.ok(
      filters.some(([, k, f, v]) => k === "eq" && f === field && v === value),
    );
  assert.ok(
    filters.some(
      ([, k, f, v]) => k === "in" && f === "issues.machine_id" && v[0] === "m",
    ),
  );
  assert.ok(
    filters.every(
      ([, k]) => !["insert", "update", "delete", "upsert"].includes(k),
    ),
  );
  const other = await call("operator", false);
  assert.deepEqual(await other.response.json(), []);
  assert.equal(
    other.filters.some(([table]) => table === "crm_tasks"),
    false,
  );
});
