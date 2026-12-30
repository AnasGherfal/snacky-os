"use server";
import { getCurrentProfile } from "./auth";
import { hasAnyRole } from "./authz";
import { getSupabaseAdminClient } from "./supabase-server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

export async function saveOperations(data: FormData) {
  const user = await getCurrentProfile(),
    db = getSupabaseAdminClient();
  if (
    !db ||
    !user ||
    user.active_status !== "active" ||
    user.must_change_password ||
    !hasAnyRole(user, ["owner", "admin", "supervisor", "crm"]) ||
    process.env.SNACKY_OPS_DESK !== "1"
  )
    throw Error("Denied");
  const value = (name: string) =>
    String(data.get(name) ?? "")
      .trim()
      .slice(0, 180);
  const version = Number(value("version")),
    id = value("id"),
    watch = value("kind") === "watch";
  const machines = watch
    ? [id]
    : [...new Set(data.getAll("machines").map(String))];
  const responsible = value("responsible");
  const [valid, person] = await Promise.all([
    db.from("machines").select("id").in("id", machines).eq("status", "active"),
    db
      .from("profiles")
      .select("id")
      .eq("id", responsible)
      .eq("active_status", "active")
      .in("role", ["crm", "owner", "admin", "supervisor"])
      .maybeSingle(),
  ]);
  const fail = () => redirect("/issues?opsError=1");
  if (
    !person.data ||
    !machines.length ||
    valid.data?.length !== machines.length ||
    !Number.isSafeInteger(version) ||
    version < 0
  )
    return fail();
  const base = { version: version + 1, editor: user.id };
  if (watch) {
    const windows = Array.from({ length: 7 }, (_, i) => {
      const s = value("day" + i);
      if (!s) return null;
      if (s === "-") return [];
      const parts = s.split("-");
      if (
        parts.length !== 2 ||
        parts.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(t))
      )
        return fail();
      const w = parts.map(
        (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)),
      );
      if (w[0] >= w[1]) return fail();
      return w;
    });
    const patch = {
      ...base,
      windows,
      coordinator: responsible,
      quiet_from: Number(value("from")),
      quiet_until: Number(value("until")),
      pause: value("pause") || null,
    };
    const table = db.from("ops_watch");
    const result = await (
      version
        ? table.update(patch).eq("machine_id", id).eq("version", version)
        : table.insert({ ...patch, machine_id: id })
    )
      .select("machine_id")
      .single();
    if (result.error) return fail();
  } else {
    if (!value("provider") || !value("due")) return fail();
    const patch = {
      ...base,
      machines,
      responsible,
      category: value("category"),
      provider: value("provider"),
      reference: value("reference"),
      plan: value("plan"),
      due: value("due"),
      payment: value("payment"),
      cost: value("cost") || null,
      interval_days: value("interval") || null,
    };
    if (
      value("advance") === "yes" &&
      patch.category === "inspection" &&
      patch.interval_days
    ) {
      const days = Number(patch.interval_days);
      if (!Number.isInteger(days) || days < 1 || days > 3650) return fail();
      patch.due = new Date(Date.now() + 7200000 + days * 86400000)
        .toISOString()
        .slice(0, 10);
    }
    const table = db.from("ops_service");
    const result = await (
      version
        ? table.update(patch).eq("id", id).eq("version", version)
        : table.insert({ ...patch, id })
    )
      .select("id")
      .single();
    if (result.error) return fail();
  }
  revalidatePath("/issues");
  redirect(watch ? "/issues?machine_id=" + id : "/issues#services");
}
