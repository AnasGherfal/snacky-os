import "server-only";
import type { getSupabaseAdminClient } from "./supabase-server";
import {
  assess,
  simultaneous,
  recovery,
  type Evidence,
  type Hour,
} from "./operations-health";
import type { XyActivityHour } from "./xy-stock-activity-alert-rules";
type Input = Evidence & {
  hourly: XyActivityHour[] | null;
  prior: Record<string, Hour> | null;
  counts: Record<string, number> | null;
};
export async function scanOperations(
  db: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  now: Date,
  salesReady: boolean,
) {
  const [inputs, issues] = await Promise.all([
    db.rpc("ops_inputs"),
    db
      .from("issues")
      .select("id,machine_id,field_completed_at")
      .not("field_completed_at", "is", null)
      .is("archived_at", null)
      .not("status", "in", "(resolved,closed)"),
  ]);
  if (inputs.error || issues.error)
    throw Error("Operations evidence unavailable");
  const time = now.getTime(),
    end = Math.floor(time / 3600000);
  const machines = (inputs.data as Input[]).map(
    ({ prior, hourly, counts, ...e }) => {
      const hours: Record<string, Hour> = {};
      for (const [k, v] of Object.entries(prior ?? {}))
        if (+k >= end - 24 * 58) hours[k] = { ...v, sales: 0 };
      for (const h of hourly ?? []) {
        const k = Date.parse(h.day + "T00:00:00+02:00") / 3600000 + h.hour;
        if (!hours[k] || hours[k].batches <= h.batches)
          hours[k] = {
            slots: h.slots,
            batches: h.batches,
            units: h.units,
            sales: 0,
          };
      }
      for (const [k, n] of Object.entries(counts ?? {}))
        hours[k] = {
          ...(hours[k] ?? { slots: 0, batches: 0, units: 0 }),
          sales: n,
        };
      return { ...e, hours, salesReady };
    },
  );
  const rows = machines.map((machine) => {
    const { hours, ...evidence } = machine;
    const outcomes = Object.fromEntries(
      (issues.data ?? [])
        .filter((i) => i.machine_id === machine.id)
        .map((i) => [
          i.id,
          recovery(machine, i.field_completed_at, "field", time),
        ]),
    );
    return {
      hours,
      evidence,
      assessment: assess(machine, time),
      recovery: outcomes,
    };
  });
  const result = await db.rpc("ops_publish", {
    stamp: now.toISOString(),
    rows_in: rows,
    cluster: simultaneous(machines, time),
  });
  if (result.error)
    throw Error("Operations publish failed: " + result.error.code);
}
