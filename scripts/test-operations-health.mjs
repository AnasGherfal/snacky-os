import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assess,
  access,
  simultaneous,
  recovery,
} from "../src/lib/operations-health.ts";
const now = Date.parse("2026-12-30T11:20:00+02:00"),
  H = 3600000,
  iso = (t) => new Date(t).toISOString();
function fixture(patch = {}) {
  const hours = {};
  for (let w = 0; w <= 4; w++)
    for (let i = 1; i <= 2; i++)
      hours[Math.floor(now / H) - w * 168 - i] = {
        slots: 49,
        batches: 5,
        units: w ? 4 : 0,
        sales: 0,
      };
  return {
    id: "a",
    name: "Campus",
    active: true,
    windows: Array.from({ length: 7 }, (_, i) => (i === 5 ? [] : [480, 1080])),
    days: [],
    excluded: [],
    pause: null,
    status: "1",
    checked: iso(now),
    lastOnline: iso(now - 20 * 60000),
    samples: 30,
    online: 29,
    offlineRun: 2,
    stockAt: iso(now),
    slots: 49,
    expected: 49,
    stocked: 44,
    decrease: null,
    sale: null,
    failed: 0,
    pending: 0,
    verified: null,
    hours,
    minimum: 2,
    threshold: 5,
    salesReady: false,
    ...patch,
  };
}
test("HT Mall overnight and temporary closure suppress offline incidents", () => {
  const e = fixture({ status: "0", windows: Array(7).fill([720, 1440]) });
  assert.equal(assess(e, now).signal, "closed");
  assert.equal(
    assess(fixture({ status: "0", pause: "2026-12-30" }), now).signal,
    "closed",
  );
});
test("Khalij requires repeated offline readings and an online baseline", () => {
  for (const [p, expected] of [
    [{}, true],
    [{ samples: 1 }, false],
    [{ offlineRun: 1 }, false],
    [{ online: 3 }, false],
    [{ checked: null }, false],
  ])
    assert.equal(
      assess(fixture({ status: "0", ...p }), now).unexpected,
      expected,
    );
});
test("Attahadi busy morning detects proxy gap without claiming lost sales", () => {
  assert.equal(assess(fixture(), now).gap.units, 8);
  for (const patch of [
    { sale: iso(now - H) },
    { decrease: iso(now - H) },
    { pending: 1 },
    { hours: {} },
    { stocked: 0 },
    { slots: 46 },
    { stockAt: iso(now - H) },
  ])
    assert.equal(assess(fixture(patch), now).gap, null);
});
test("school weekend and gym Friday 16:00 Tripoli", () => {
  const e = fixture();
  e.windows[6] = [];
  for (const d of [2, 3])
    assert.equal(access(e, Date.UTC(2027, 0, d - 1, 10)), "closed");
  e.windows[5] = [960, 1440];
  assert.equal(access(e, Date.UTC(2027, 0, 1, 13, 59)), "closed");
  assert.equal(access(e, Date.UTC(2027, 0, 1, 14)), "open");
});
test("online is insufficient to verify dispensing or a queued change", () => {
  const after = iso(now - H);
  assert.equal(recovery(fixture(), after, "field", now), "pending");
  assert.equal(
    recovery(fixture({ pending: 1, verified: iso(now) }), after, "sync", now),
    "pending",
  );
  assert.equal(
    recovery(fixture({ verified: iso(now) }), after, "sync", now),
    "verified",
  );
  assert.equal(
    recovery(fixture({ decrease: iso(now) }), after, "field", now),
    "movement",
  );
  assert.equal(
    recovery(fixture({ sale: iso(now) }), after, "field", now),
    "sale",
  );
  assert.equal(
    recovery(fixture({ excluded: ["2026-12-30"] }), after, "field", now),
    "inspection",
  );
});
test("shared outage excludes stale, long offline and inactive units", () => {
  const outage = fixture({ status: "0" });
  assert.deepEqual(
    simultaneous(
      [
        outage,
        { ...outage, id: "b" },
        { ...outage, id: "c", active: false },
        { ...outage, id: "d", checked: null },
        { ...outage, id: "e", lastOnline: iso(now - H) },
      ],
      now,
    ),
    ["a", "b"],
  );
});
test("old XY conflicts do not mask a fresh gap or count as verification", () => {
  const e = fixture({ conflicts: 13, margin: 1.5, verified: iso(now) });
  assert.equal(assess(e, now).signal, "quiet");
  assert.equal(assess(e, now).forecast, 12);
  assert.equal(recovery(e, iso(now - H), "sync", now), "pending");
  assert.equal(assess(fixture(), now).forecast, null);
});
