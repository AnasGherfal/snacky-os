# Snacky OS — numbered upgrade roadmap

Established 2026-11-30. Update this document as each numbered workstream is verified. A merged PR alone does not mean an operational problem is solved. Preserve canonical inventory/cash ledgers and audit history.

## Execution sequence

| # | Workstream | Acceptance criteria |
|---:|---|---|
| 1 | Stability & releases | Current PRs green; typecheck/build and role smoke evidence; deployed revision verified; rollback and incident runbook maintained. |
| 2 | Machines & locations | Every operating physical machine linked to its confirmed site; XY identity, actual configured selections, contract and distance evidence reconciled; no inferred mappings. |
| 3 | Route execution & XY | Full normal/offline visit tested, actual machine layout, pending writes visible, retry-safe completion, no duplicate deductions. |
| 4 | Inventory discrepancies | Classify old cases by cause and evidence, resolve only through approved ledger workflow; prevent recurring discrepancies. |
| 5 | Cash reconciliation | Each removal traceable to count and dated verified XY comparison; distinguish source gaps from shortages; reconcile through existing financial procedures. |
| 6 | Customer Relations | Assigned ownership, explicit next action and due date for active leads; shared work, case support, evidence-based team performance. |
| 7 | Rent & contracts | Periods, recurring obligations, due dates, renewal, payment and finance verification linked to real site. |
| 8 | Storage & purchasing | Physical count and receipt-to-storage-to-route flow; reliable carton/loose units; demand coverage and discrepancies visible. |
| 9 | Employees | Role-specific daily tasks, outcomes, exceptions, workload and accountability. |
| 10 | Sales data | Verified coverage per source and period; missing data unavailable, not zero; no double-counting overlapping reports. |
| 11 | Machine profitability | Revenue, COGS, rent, labor, transport and maintenance by verified machine/site; incomplete costs explicitly shown. |
| 12 | Product intelligence | Sales rate, margin, stockouts and slow stock by machine, based on complete periods. |
| 13 | Finance & expansion | Physical available funds versus ledger, obligations, owner/investor balances, financing and investment scenarios. |
| 14 | Management command center | One prioritized actionable queue with accountable owner, severity and direct record links. |
| 15 | Automation & notifications | Idempotent reminders and assignments; no silent side effects or duplicate delivery. |
| 16 | UX & visual review | Real authenticated desktop/mobile, Arabic RTL and English review for each workflow; consistency and accessibility. |
| 17 | Security & scalability | Role isolation, least privilege, tested restore, measured performance, safe pagination and multi-machine capacity. |

Sales coverage (#10) must be validated before profitability decisions (#11–13); UX and security are cross-cutting requirements, not deferred until the end.

## Baseline snapshot — 2026-11-30

Read-only audit: 10 active machine records lacked site links; 248 open route discrepancy records (176 terminal overages, 33 stop shortages, 22 terminal shortages, 17 negative bag balances); 45 of 57 active leads unassigned and 47 lacked next action; 5 current-month removals awaiting count, 39 counted records lacked a dated formal expected-cash source. Five location obligations overdue and six paid records awaiting Finance verification. Three previous-day routes still open. These are recorded statuses, not proof of missing money, goods or employee fault. Re-run source queries before decisions. Latest active monthly report ended November 17; coverage of detailed sources differs.

## Release gate (workstream 1)

1. Keep changes scoped to one workstream. Review changed files, role access, financial effects, idempotency and migrations.
2. PR must pass every applicable GitHub workflow on its current head. Check the repository-wide regression sweep, typecheck and production build; investigate real failures instead of suppressing them. When base changes, verify integration on the new base.
3. Use disposable local QA with synthetic users only. No production Supabase secrets, real employee passwords or XY commands in CI. Run `SNACKY_SMOKE_LOCAL_QA=1 SNACKY_SMOKE_REQUIRED=1 npm run smoke:auth-pages` only with local application and local Supabase endpoints. This smoke checks page access, not end-to-end mutations or visual quality. Keep role and business workflow tests separate.
4. Before releasing, note the exact currently running Railway commit and deployment ID; check pending cash/route/receipt submissions. Make potentially disruptive releases during a coordinated quiet period. Never force-complete a route or change financial records to make smoke tests pass.
5. After merging, verify Railway's new deployment references the intended commit, replicas are running and health check succeeds. Review runtime/HTTP error logs. Test affected authenticated screens and permissions, including Arabic/mobile layouts; use controlled local test records for mutations.
6. Mark separately: code merged, deployment healthy, workflow tested. Do not mark an entire workstream complete with only a green build.
7. If a release causes a confirmed regression, stop further merges; preserve pending submissions and audit evidence; assess a targeted revert or Railway rollback. Database migrations and data are not rolled back merely by reverting code. Never reset a live database.

Hosting as inspected: Railway environment named staging is the connected operational application, master triggers builds automatically, current health path /login. A login health check is not authenticated workflow verification. Railway checkSuites was false during inspection; CI gating configuration is an outstanding administrative task. Do not assume a separate disposable staging database exists.

## Status

- #1 in progress: universal build/typecheck workflow and local QA safety proposed; deployment verification still required.
- #2–17: prioritize from the baseline and mark complete only against acceptance criteria.
- Earlier work: PRs #474–477 merged; #478–479 passed their original checks; #480 requires renewed checks after XY status corrections. Refresh these statuses from GitHub before merging.
