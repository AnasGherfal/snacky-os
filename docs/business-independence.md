# Business review and daily close

These changes extend the existing workspaces. Read [Machine watch](operations-desk.md) for the related CRM rollout. Route allocation changes have an independent release path in PR 520.

## What staff should do

- CRM opens Issues to check machine evidence, follow up with customers, and dispatch one field visit per fault. Check existing assignments before dispatch. Verify recovery separately from customer resolution.
- Operators check field instructions before pickup and at the stop. Use the existing proof, return and cash handover forms. A pending offline write remains an external dependency. A conflict needs review.
- Warehouse and purchasing staff open Buying lists. Count flagged products first, check operator bags and reserved pickup quantities, then select verified boxes for the existing local checklist. Recheck stock before ordering. Receiving, receipts and payment recording still use the existing purchase flow.
- Management opens Operations to review unresolved decisions and missing evidence. Drill down before judging a discrepancy. Review the seven-day window weekly and use Growth decisions for the working capital check.

## Boundaries and source records

| Decision | Evidence reused | Interpretation |
| --- | --- | --- |
| Dispatch | CRM issues, field tasks, stop and pickup records | Route reminders share the existing assignment. They never close a customer case. |
| Cash close | Existing collection, reconciliation and custody records | Open categories can overlap. Count and removal times differ. Missing intervals preclude a reliable sales comparison. No salary or ledger adjustments. |
| Buying | Active monthly product report, XY slots, inventory by location, open route lines, received purchase lines | An estimate for review. The purchase and receiving workflows retain posting authority. |
| Workload | Recorded stop intervals | A visit interval excludes unknown preparation and travel. Do not use for payroll or automatic capacity limits. |
| Commercial performance | Received unit costs, recorded selling prices and observed velocity | Cost pressure and empty-lane demand are review signals. They do not establish substitution, lost sales or suitability for a physical lane. |
| Growth | Existing liquidity and profitability inputs | Deduct investor reserves, restocking and minimum working cash from cash after debt. Test the machine price against the remainder. At least three complete months enable low, average and high historical scenarios. Only losses reduce the modeled buffer. This does not authorize spending. |
| Commissioning | Active machine mappings, location, configured lanes and visible XY stock | Missing data goes to review. This diagnostic cannot certify installation, payment devices or cash float. |

Closeout reads outstanding source rows again each day. It does not copy balances, create a second assignment queue, certify a financial close or infer a clean ledger from an unavailable query. A completed live sync within 90 minutes is a recency signal only. Check transaction coverage separately.

## Forecast limits

The Tripoli buying window runs from today through the Friday after the upcoming Saturday run. The latest active report must span 7–31 days and end within seven days. Transaction count approximates units. Divide by scheduled selling days and project across open dates. Check historical schedule changes, stockouts and seasonal shifts manually. Subtract visible stock separately at each site. Exclude hidden lanes and flag stale, future, fallback or invalid readings. Missing sites and unmapped demand can understate needs.

The higher of active reservations and forecast shortage is a lower bound assuming overlap. Subtract storage once and round to supplier packs. Operator custody is separate. Check route destination overlap before selecting reserved lines. Two unresolved discrepancies in 30 days trigger a count recommendation. Review supplier lead time, actual costs, expiry, storage space, available cash and outstanding commitments before ordering. A predicted gap before Saturday is a review priority only.

## Release and rollback

1. Confirm an isolated database and verified restore point. Check the existing liquidity attestation migration (20261026143000) and the live sales worker configuration. Never use an environment label as proof of isolation.
2. Test the desk migration and 20261230000200_operations_review.sql on the isolated copy. The latter adds three functions and no tables. Confirm management-only close, planner-only buying and service-only reminder grants with real authenticated identities. Test inactive users and password resets.
3. Enable SNACKY_BUSINESS_REVIEW=1 for the review panels. Compare totals against source records. Test both languages, missing receipts, shortages, conflicting writes, carried cash and insufficient reserves.
4. Independently confirm shifts before setting SNACKY_CLOSE_REMINDERS=1. The existing XY job sends in-app reminders between 17:00 and 20:00 Tripoli time. Replay twice and check at most one notification per employee, area and date. Confirm links and next-day carryover. Leave disabled if shifts differ. SNACKY_OPS_DESK is independent.
5. Keep automatic assignment disabled until route revalidation, physical offline recovery, quantity verification, stop completion and cash handover pass an observed week. Test lost connectivity before and after each confirmation.
6. To roll back, disable the switches, redeploy the prior revision and verify the old job path. Retain existing audit records. Remove the new functions only after checking consumers. No financial or inventory reversal is needed for these projections.

Outstanding work includes transaction coverage repair, complete commissioning, delegated spending approval, supplier comparisons, real shift windows, measured lane trials, cost allocation, a dated cash forecast and location ranking. Do not enable autonomous decisions from these projections.
