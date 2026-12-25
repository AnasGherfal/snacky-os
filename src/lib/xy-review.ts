export type QueueRow = {
  route_id: string;
  machine_id: string;
  slot_code: string;
  status: string;
  last_error: string | null;
};

// Only operational flags leave the server. One lane may have two queue records.
export function groupXyReview(rows: readonly QueueRow[]) {
  const groups = new Map<string, {
    route: string; machine: string; lanes: Set<string>; offline: boolean; conflict: boolean;
  }>();
  for (const row of rows) {
    if (!["pending","conflict"].includes(row.status)) continue;
    const key = row.route_id + "/" + row.machine_id;
    const group = groups.get(key) ?? {
      route: row.route_id, machine: row.machine_id, lanes: new Set<string>(), offline: false, conflict: false,
    };
    group.lanes.add(row.slot_code);
    group.offline ||= /offline|not online|设备不在线/i.test(row.last_error ?? "");
    group.conflict ||= row.status === "conflict";
    groups.set(key, group);
  }
  return [...groups.values()].sort((a,b) => Number(b.conflict) - Number(a.conflict) || Number(b.offline) - Number(a.offline));
}
