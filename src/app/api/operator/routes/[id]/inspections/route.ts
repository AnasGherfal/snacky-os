import { getCurrentProfile } from "@/lib/auth";
import { hasAnyRole } from "@/lib/authz";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
export const dynamic = "force-dynamic";
export async function GET(
  _: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const reply = (rows: unknown, status = 200) =>
    Response.json(rows, {
      status,
      headers: { "Cache-Control": "private,no-store" },
    });
  if (process.env.SNACKY_OPS_DESK !== "1") return reply([]);
  const user = await getCurrentProfile(),
    db = getSupabaseAdminClient(),
    { id } = await params;
  if (
    !user ||
    !db ||
    !user.team_member_id ||
    user.active_status !== "active" ||
    user.must_change_password ||
    !hasAnyRole(user, ["operator", "admin", "owner", "supervisor"])
  )
    return reply([], 403);
  const stops = await db
    .from("route_stops")
    .select("machine_id,routes!inner(operator_id,status)")
    .eq("route_id", id)
    .eq("routes.operator_id", user.team_member_id)
    .in("routes.status", ["assigned", "in_progress", "pickup_confirmed"])
    .not("status", "in", "(completed,skipped,canceled)");
  if (stops.error) return reply([], 503);
  if (!stops.data.length) return reply([]);
  const result = await db
    .from("crm_tasks")
    .select(
      "id,issue_id,priority,notes,title,issues!inner(machine_id,machines(name))",
    )
    .eq("assigned_to", user.team_member_id)
    .eq("task_type", "field_action")
    .is("archived_at", null)
    .eq("is_practice", false)
    .neq("status", "completed")
    .is("issues.archived_at", null)
    .not("issues.status", "in", "(resolved,closed)")
    .in(
      "issues.machine_id",
      stops.data.map((s) => s.machine_id),
    );
  if (result.error) return reply([], 503);
  return reply(
    result.data.map((x) => {
      const issue = Array.isArray(x.issues) ? x.issues[0] : x.issues;
      const machine = Array.isArray(issue.machines)
        ? issue.machines[0]
        : issue.machines;
      return {
        id: x.id,
        issue: x.issue_id,
        priority: x.priority,
        notes: x.notes || x.title,
        machine: issue.machine_id,
        name: machine?.name,
      };
    }),
  );
}
