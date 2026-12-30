# Machine watch and field work

This release is disabled by default. It extends Issues, CRM field dispatch, the notification bell and the existing authenticated XY cron. No extra scheduler, vendor write, device command or financial transaction is required.

## Review and activation

1. Verify the target database separately from the Railway environment name. Use a disposable database with current CRM, notifications, XY history and queue migrations for integration testing. Run the additive migration in this release there first.
2. Confirm the XY worker has service access to the stock history function, transaction batches, slot view, issue audit and notification triggers. Check that the service account can create a CRM issue and that a staff account can assign it without elevated privileges. Direct client access to ops tables and RPCs is revoked.
3. Set SNACKY_OPS_DESK=1 in the isolated test deployment. This enables real issue and notification writes on the connected database. Verify Tripoli schedules and the coordinator in Issues → Machine watch. The initial windows are monitoring assumptions migrated from the old profiles. An empty time field means unknown. A hyphen closes that day. Confirm all gym hours beyond the known Friday reopening. Temporary pauses and excluded dates override recurring windows. Monitoring settings do not modify refill access rules.
4. Inspect two consecutive scans. Confirm one open case per sustained abnormal episode, CRM notification delivery, no physical dispatch until assigned, quiet hours, simultaneous outage grouping, and disabled records. Ahed should open a current issue first, enter symptoms, tools and proof requirements, then assign it. A new field report deliberately uses the existing shared operator queue. Individual complaints retain their own contact, compensation and resolution records. Review similar reports before assigning a second visit.
5. Test a non-production operator account on mobile. Verify the pickup and stop reminders point to the same assignment. Only the existing field form records proof or completion. The checklist boxes are temporary aids. Confirm that route, stock and cash ledgers remain unchanged. Verify that field completion does not close the customer record.
6. Add service details, payment state and next due date from verified records only. Shared services can cover multiple machines. A reminder is sent in the week before the due date and again when due. Completing a recurring inspection advances its date. Internet renewals require an explicit record update. No payment is initiated.
7. Before enabling on a live system, review the query plan and worker runtime at fleet volume, check error logs, test the actual RLS and assignment policies with distinct accounts and confirm that the monitoring role receives notifications. To disable, remove the flag and redeploy. This restores the previous alert path. Retain history and handle existing issues through CRM.

## Evidence and limits

- A recent XY poll is separate from proof that a machine was online. Offline checks require a configured open interval, repeated readings and at least 80% online across 12 or more comparable observations. A common interruption is a hypothesis. A persistent group is escalated after two hours. A sustained individual alert is escalated after four hours during the alert window. CRM dispatch retains its own acknowledgment and escalation rules.
- The worker retains 58 days of hourly summaries and refreshes from a seven-day stock history query. Expect a warm-up of at least three comparable weekdays for stock-based inactivity. New or short histories do not establish an anomaly. The live transaction gate and non-deleted mapped sale rows are separate from the stock proxy. The method adapts to recent patterns without a year-over-year seasonal model.
- A gap forecast uses the median comparable decrease multiplied by the current mean margin across stocked lanes. It assumes the same product mix and an interrupted selling window. It is unavailable if any stocked lane lacks positive price or cost. It cannot establish actual lost profit.
- A completed stop is a visit. Check the refill record before assuming products were added. A stock decrease can arise from service or corrections. Neither movement nor restored connectivity proves correct dispensing, change or refund. Review inspection evidence and contact the customer before resolving. No hardware state is inferred from a balance.
- The desk reads bounded recent history. It does not predict live operator proximity, initiate supplier requests or automatically reroute an operator. Existing technical and financial notifications outside the replaced offline and inactivity paths retain their routing.

## Local reproduction

Run npm ci, npm run typecheck and npm run build. Run the focused tests with the repository alias loader.

```sh
node --loader ./scripts/ts-alias-loader.mjs --experimental-strip-types --test scripts/test-operations-health.mjs scripts/test-operations-inspections.mjs
```

The isolated database harness uses PGlite 0.6.4 with fixture tables. Run from the repository root. It never reads a database URL. Production triggers and PostgREST relationships require separate integration testing.

```sh
scratch=$(mktemp -d)
npm install --prefix "$scratch" @electric-sql/pglite@0.6.4
cp scripts/test-operations-desk-db.mjs "$scratch/"
node "$scratch/test-operations-desk-db.mjs"
```
