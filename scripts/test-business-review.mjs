import test from "node:test";
import assert from "node:assert/strict";
import { supplyReview } from "../src/lib/supply-review.ts";
import { closingItems, capitalStress } from "../src/lib/business-review.ts";
const site = {
  name: "Campus",
  days: [1, 2, 3, 4, 5, 6, 7],
  units: 4,
  capacity: 16,
  lanes: 1,
  sold: 54,
  valid: true,
  fresh: true,
};
const item = {
  id: "a",
  name: "A",
  pack: 8,
  price: 4,
  cost: 2,
  previous: 1.75,
  lead: 1,
  physical: 3,
  custody: 0,
  reserved: 0,
  negative: false,
  cases: 0,
  sites: [site],
};
const report = {
  day: "2026-12-30",
  start: "2026-12-01",
  end: "2026-12-27",
  items: [item],
};
const review = (patch = {}, extra = {}) =>
  supplyReview({ ...report, ...extra, items: [{ ...item, ...patch }] }).rows[0];
test("shopping horizon spans the year boundary, arrives before shortage and rounds to boxes", () => {
  const r = supplyReview(report);
  assert.equal(r.shoppingDay, "2027-01-02");
  assert.equal(r.through, "2027-01-08");
  assert.equal(r.rows[0].required, 13);
  assert.equal(r.rows[0].arrival, "2027-01-02");
  assert.equal(r.rows[0].orderBy, "2027-01-01");
  assert.equal(r.rows[0].suggestedBoxesQty, 2);
  assert.equal(r.rows[0].estimatedCost, 32);
  assert.equal(r.rows[0].draft.suggestedQty, 16);
});
test("a closure reduces selling days, other locations cannot absorb local surplus", () => {
  assert.equal(
    review({ sites: [{ ...site, excluded: ["2026-12-31"] }] }).required,
    11,
  );
  assert.equal(
    review({ sites: [{ ...site, calendar: "@closed 2026-12-31..2027-01-01" }] })
      .required,
    9,
  );
  assert.equal(
    review({ sites: [site, { ...site, capacity: 100, units: 99 }] }).required,
    13,
  );
  assert.equal(review({ physical: 99 }).required, 0);
});
test("reservations cannot be sold twice, custody requires review, price increases can remove margin", () => {
  assert.equal(review({ reserved: 9 }).free, 0);
  assert.equal(review({ reserved: 9 }).required, 13);
  assert.equal(review({ reserved: 22 }).required, 19);
  assert.equal(review({ reserved: 22 }).emergency, true);
  assert.equal(review({ custody: 7 }).draft, null);
  assert.equal(review({ custody: 7 }).proposal.suggestedQty, 16);
  assert.equal(review({ cost: 4 }).marginRisk, true);
  assert.equal(review({ cost: 4 }).proposal, null);
  assert.equal(review({ cases: 2 }).count, true);
});
test("unknown supply and stale sales never generate an actionable list", () => {
  for (const patch of [
    { negative: true },
    { pack: 1 },
    { cost: null },
    { sites: null },
    { sites: [{ ...site, sold: null }] },
    { sites: [{ ...site, fresh: false }] },
    { sites: [{ ...site, valid: false }] },
  ])
    assert.equal(review(patch).proposal, null);
  assert.equal(review({}, { day: "2027-01-05" }).proposal, null);
});
test("a cash balance equal to a machine price leaves no working capital", () => {
  const input = {
    afterDebt: 28000,
    minimum: 3000,
    restock: 5000,
    machine: 28000,
    investor: 1000,
    months: [-1700, 500, 900],
  };
  const result = capitalStress(input);
  assert.equal(result.after, -9000);
  assert.equal(result.scenarios[0].buffer, -10700);
  assert.equal(result.scenarios[2].buffer, -9000);
  assert.equal(capitalStress({ ...input, months: [500] }).scenarios.length, 0);
  assert.equal(capitalStress({ ...input, afterDebt: NaN }), null);
});
test("missing close sources are unknown and offline sync waits externally", () => {
  const data = {
    day: "2026-12-30",
    sync: { pending: 2, conflicts: 1 },
    cash: { variances: 3 },
    inventory: {},
    stops: {},
    purchases: {},
    tasks: {},
  };
  const rows = closingItems(data, null, [], false);
  const flag = (en) => rows.find((x) => x.en.includes(en)).kind;
  assert.equal(flag("Awaiting XY"), "external");
  assert.equal(flag("conflicts"), "staff");
  assert.equal(flag("Cash variance"), "decision");
  assert.equal(flag("CRM"), "unknown");
  assert.equal(flag("verify returns"), "unknown");
});
