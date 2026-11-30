import { WorkspaceDisclosure, MobileCardList, MobileRecordCard, MobileField } from "@/components/ui";
import { resolveFinancePeriod, recentFinanceRows } from "@/lib/finance-workspace-period";
import { getServerI18n } from "@/lib/i18n/server";
/* eslint-disable @typescript-eslint/no-explicit-any */
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  DataTable,
  EmptyState,
  ErrorState,
  FormField,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
} from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canViewFinancials, hasAnyRole } from "@/lib/authz";
import {
  computeFinanceBalancesFromCutoff,
  FINANCE_RECONCILIATION_CUTOFF_DATE,
  formatFinanceMoney,
  isFinanceLedgerTransaction,
  financeProfitRecognitionDate,
  RECONCILED_OPENING_BALANCES,
  signedAmount,
  sumFinanceProfitRows,
  sumFinanceRows,
  type FinanceBalances,
} from "@/lib/finance-balance";
import { updateFinanceSettings } from "@/lib/finance-actions";
import {
  buildFinanceClarificationPrompts,
  buildFinanceReviewGroups,
} from "@/lib/finance-import";
import {
  FINANCE_TRANSACTIONS_TABLE,
  applyVisibleFinanceLedgerFilter,
  isVisibleFinanceLedgerRow,
  loadCompleteFinanceLedgerRows,
  supabaseErrorDetails,
} from "@/lib/finance-ledger";

export const dynamic = "force-dynamic";

type FinanceSearchParams = {
  period?: string;
  date_from?: string;
  date_to?: string;
  settingsSaved?: string;
  settingsError?: string;
};

type FinanceRow = {
  id: string;
  transaction_date: string;
  created_at?: string | null;
  metadata?: { service_month?: unknown } | null;
  direction: "money_in" | "money_out";
  transaction_kind: string;
  transaction_type: string | null;
  description: string | null;
  signed_amount: number | string | null;
  amount?: number | string | null;
  currency?: string | null;
  account_id?: string | null;
  transaction_effect?: string | null;
  source_account_id?: string | null;
  destination_account_id?: string | null;
  import_status?: string | null;
  final_bucket: string | null;
  review_status: string | null;
  needs_review: boolean | null;
  transaction_status?: string | null;
};

type OpeningBalanceRow = {
  account_id: keyof FinanceBalances;
  currency: string;
  balance_date: string;
  opening_balance: number | string;
};

function financeAllowed(
  profile: Awaited<ReturnType<typeof getCurrentProfile>>,
) {
  return (
    profile &&
    canViewFinancials({
      id: profile.id,
      role: profile.role,
      roles: profile.roles,
      canAddProducts: profile.can_add_products,
      teamMemberId: profile.team_member_id,
      activeStatus: profile.active_status,
    })
  );
}

function amount(row: FinanceRow) {
  return signedAmount(row);
}

function openingBalancesFromRows(
  rows: OpeningBalanceRow[] | null | undefined,
  fallback: Partial<FinanceBalances>,
): FinanceBalances {
  const balances: FinanceBalances = {
    snacky_lyd: Number(
      fallback.snacky_lyd ?? RECONCILED_OPENING_BALANCES.snacky_lyd,
    ),
    snacky_usd: Number(
      fallback.snacky_usd ?? RECONCILED_OPENING_BALANCES.snacky_usd,
    ),
    owner_lyd: Number(
      fallback.owner_lyd ?? RECONCILED_OPENING_BALANCES.owner_lyd,
    ),
    owner_usd: Number(
      fallback.owner_usd ?? RECONCILED_OPENING_BALANCES.owner_usd,
    ),
  };

  (rows ?? []).forEach((row) => {
    if (row.account_id in balances)
      balances[row.account_id] = Number(row.opening_balance ?? 0);
  });

  return balances;
}

function StatCard({
  label,
  value,
  note,
  tone = "default",
}: {
  label: string;
  value: string;
  note?: string;
  tone?: "default" | "positive" | "negative" | "strong";
}) {
  const valueClass =
    tone === "positive"
      ? "text-emerald-700"
      : tone === "negative"
        ? "text-rose-700"
        : tone === "strong"
          ? "text-slate-950"
          : "text-slate-900";
  return (
    <div className="surface-card">
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </div>
      <div
        className={`mt-2 break-words text-lg font-semibold tabular-nums tracking-tight sm:text-2xl ${valueClass}`}
      >
        {value}
      </div>
      {note ? <div className="mt-2 text-xs text-slate-500">{note}</div> : null}
    </div>
  );
}

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<FinanceSearchParams>;
}) {
  const profile = await getCurrentProfile();
  if (!financeAllowed(profile)) redirect("/unauthorized");

  const { locale } = await getServerI18n();
  const tr = (en: string, ar: string) => locale === "ar" ? ar : en;
  const params = await searchParams;
  const periodRange = resolveFinancePeriod(params);
  if (!periodRange.valid) return <ErrorState title={tr("Invalid date range","نطاق تاريخ غير صحيح")} body={tr("Enter valid dates with the start on or before the end. No financial total was calculated.","اختر تواريخ صحيحة بحيث لا تكون البداية بعد النهاية. لم يتم حساب أي إجمالي مالي.")} action={<SecondaryButton href="/finance">{tr("Back to finance","العودة للمالية")}</SecondaryButton>} />;
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) {
    return (
      <>
        <ErrorState
          title="Finance unavailable"
          body="Supabase is not configured, so Snacky OS cannot load finance data."
        />
      </>
    );
  }
  const [settingsResult, openingBalancesResult, transactionsResult] =
    await Promise.all([
      supabase
        .from("finance_settings")
        .select(
          "opening_balance, opening_balance_snacky_lyd, opening_balance_snacky_usd, opening_balance_owner_lyd, opening_balance_owner_usd, opening_balance_date, reconciliation_cutoff_date, default_currency, exchange_rate_usd_to_lyd, updated_at",
        )
        .eq("id", "default")
        .maybeSingle(),
      supabase
        .from("finance_opening_balances")
        .select("account_id, currency, balance_date, opening_balance")
        .eq("balance_date", FINANCE_RECONCILIATION_CUTOFF_DATE),
      loadCompleteFinanceLedgerRows({
        label: "finance overview",
        buildQuery: (columns, level, from, to) => {
          const query = supabase
            .from(FINANCE_TRANSACTIONS_TABLE)
            .select(columns.join(", "), { count: "exact" })
            // Stable deterministic order is essential across pagination.
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to);
          return applyVisibleFinanceLedgerFilter(query, level);
        },
      }),
    ]);

  if (transactionsResult.error) {
    console.error("[finance] Overview blocked because the full ledger could not be verified", {
      table: FINANCE_TRANSACTIONS_TABLE,
      selected_columns: transactionsResult.selectedColumns,
      supabase_error: supabaseErrorDetails(transactionsResult.error),
    });
    return <ErrorState
      title="Finance totals unavailable"
      body="The complete finance ledger could not be verified. No partial or opening-balance-only total will be shown. Review the ledger connection and retry."
      action={<SecondaryButton href="/finance">Retry</SecondaryButton>}
    />;
  }

  const accountReadIncomplete = Boolean(settingsResult.error || openingBalancesResult.error);
  const settings = settingsResult.error ? null : (settingsResult.data as any);
  const rows = (transactionsResult.data as FinanceRow[]).filter(
    (row) => row.transaction_date && isVisibleFinanceLedgerRow(row),
  );
  const currency = String(settings?.default_currency ?? "LYD");
  const cutoffDate = String(
    settings?.reconciliation_cutoff_date ??
      settings?.opening_balance_date ??
      FINANCE_RECONCILIATION_CUTOFF_DATE,
  );
  const openingBalanceIsSet = true;
  const settingsFallback = {
    snacky_lyd: Number(
      settings?.opening_balance_snacky_lyd ??
        settings?.opening_balance ??
        RECONCILED_OPENING_BALANCES.snacky_lyd,
    ),
    snacky_usd: Number(
      settings?.opening_balance_snacky_usd ??
        RECONCILED_OPENING_BALANCES.snacky_usd,
    ),
    owner_lyd: Number(
      settings?.opening_balance_owner_lyd ??
        RECONCILED_OPENING_BALANCES.owner_lyd,
    ),
    owner_usd: Number(
      settings?.opening_balance_owner_usd ??
        RECONCILED_OPENING_BALANCES.owner_usd,
    ),
  };
  const openingRows = openingBalancesResult.error
    ? []
    : (openingBalancesResult.data as OpeningBalanceRow[] | null);
  if (openingBalancesResult.error)
    console.error(
      "[finance] Failed to load finance opening balance records",
      openingBalancesResult.error,
    );
  const openingBalances = openingBalancesFromRows(
    openingRows,
    settingsFallback,
  );
  const ledgerRows = rows.filter((row) =>
    isFinanceLedgerTransaction(row, cutoffDate),
  );
  const balances = computeFinanceBalancesFromCutoff({
    rows,
    openingBalances,
    cutoffDate,
  });

  // Owner-reported real cash and bank funds are NOT ledger transactions.
  // Keep the physical position separate from income, profit and the opening balance.
  const cashBankCountResult = profile && hasAnyRole(profile, ["owner"])
    ? await supabase.from("owner_cash_bank_counts")
        .select("as_of_date,cash_on_hand_lyd,bank_lyd,created_at")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    : null;
  const cashBankCount =
    cashBankCountResult && !cashBankCountResult.error
      ? cashBankCountResult.data
      : null;
  const physicalCashAndBank = cashBankCount
    ? Number(cashBankCount.cash_on_hand_lyd) + Number(cashBankCount.bank_lyd)
    : null;
  const cashVsLedgerDifference = physicalCashAndBank === null || accountReadIncomplete
    ? null
    : Math.round((physicalCashAndBank - balances.snacky_lyd) * 100) / 100;
  const exchangeRate = Number(settings?.exchange_rate_usd_to_lyd ?? 0);
  const periodRows = ledgerRows.filter(
    (row) =>
      row.transaction_date >= periodRange.start &&
      row.transaction_date <= periodRange.end,
  );
  const periodMoneyInLyd = sumFinanceRows(periodRows, "LYD", "money_in");
  const periodMoneyOutLyd = Math.abs(
    sumFinanceRows(periodRows, "LYD", "money_out"),
  );
  const periodMoneyInUsd = sumFinanceRows(periodRows, "USD", "money_in");
  const periodMoneyOutUsd = Math.abs(
    sumFinanceRows(periodRows, "USD", "money_out"),
  );
  const periodNetLyd = periodMoneyInLyd - periodMoneyOutLyd;
  const periodNetUsd = periodMoneyInUsd - periodMoneyOutUsd;

  // Profit uses the service month only for explicitly tagged employee
  // compensation. Cash inflows, outflows and account balances ALWAYS use the
  // real payment transaction_date; there is no duplicate accrual ledger entry.
  const recognizedProfitRows = ledgerRows.filter((row) => {
    const recognition = financeProfitRecognitionDate(row);
    return Boolean(recognition && recognition >= periodRange.start && recognition <= periodRange.end);
  });
  const periodProfitLyd = sumFinanceProfitRows(recognizedProfitRows, "LYD", cutoffDate);
  const periodProfitUsd = sumFinanceProfitRows(recognizedProfitRows, "USD", cutoffDate);
  const salaryAllocatedIntoPeriodLyd = Math.abs(sumFinanceRows(
    recognizedProfitRows.filter(row => row.direction === "money_out" &&
      (row.transaction_date < periodRange.start || row.transaction_date > periodRange.end)), "LYD", "money_out",
  ));
  const earlierSalaryPaidInPeriodLyd = Math.abs(sumFinanceRows(
    periodRows.filter(row => row.direction === "money_out" &&
      (financeProfitRecognitionDate(row) ?? row.transaction_date) < periodRange.start), "LYD", "money_out",
  ));
  const reviewCount = rows.filter((row) => row.needs_review).length;
  const latestRows = recentFinanceRows(rows);
  const reviewGroups = buildFinanceReviewGroups(
    rows
      .filter((row) => row.needs_review)
      .map((row: any) => ({
        ...row,
        importStatus: "needs_review",
        sourceRow: Number(row.source_row ?? 0),
        sourceFile: "",
        sourceSheet: "",
        record: {},
        originalDescription: row.description ?? "",
        reviewReason: "Needs review",
        reviewGroupKey: row.final_bucket ?? "needs_review",
        suggestedCategory: row.final_bucket,
        suggestedAccount: row.account_id ?? "snacky_lyd",
        suggestedMachine: null,
        suggestedSourceAccount: row.source_account_id,
        suggestedDestinationAccount: row.destination_account_id,
        confidenceScore: 0.5,
        clarificationQuestion:
          "Should this transaction affect a Snacky account, an Owner account, or be ignored?",
        amount: Number(row.amount ?? Math.abs(Number(row.signed_amount ?? 0))),
        currency: row.currency ?? "LYD",
      })) as any[],
  );
  const periodLinks = [
    {
      label: tr("This month","هذا الشهر"),
      href: "/finance?period=this_month",
      key: "this_month",
    },
    {
      label: tr("Last month","الشهر الماضي"),
      href: "/finance?period=last_month",
      key: "last_month",
    },
    { label: tr("This year","هذه السنة"), href: "/finance?period=this_year", key: "this_year" },
  ];

  return (
    <>
      <PageHeader
        title={tr("Finance","المالية")}
        subtitle={tr(`Ledger balances from reconciled opening records dated ${cutoffDate} and subsequent transactions.`, `أرصدة السجل المالي من الأرصدة الافتتاحية بتاريخ ${cutoffDate} والمعاملات اللاحقة.`)}
        action={<div className="flex flex-wrap gap-2">
          {profile && hasAnyRole(profile, ["owner"]) ? <SecondaryButton href="/finance/liquidity">Owner cash &amp; debts / السيولة</SecondaryButton> : null}
          <PrimaryButton href="/finance/transactions/new">Manual money in/out</PrimaryButton>
        </div>}
      />

      <nav aria-label={tr("Finance workspaces","مساحات العمل المالية")} className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Link href={`/finance/transactions?date_from=${periodRange.start}&date_to=${periodRange.end}&sort=transaction_date`} className="btn-secondary">{tr("Period transactions","معاملات الفترة")}</Link>
        <Link href="/cash-collections" className="btn-secondary">{tr("Machine cash","نقد الماكينات")}</Link>
        <Link href="/finance/rent" className="btn-secondary">{tr("Posted rent","الإيجار المسجل مالياً")}</Link>
        <Link href="/purchases?module=finance" className="btn-secondary">{tr("Supplier purchases","مشتريات الموردين")}</Link>
      </nav>
      {accountReadIncomplete ? <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-900">{tr("Opening balances or financial settings could not be verified. Account and period totals are hidden until the source is available.","تعذر التحقق من الأرصدة الافتتاحية أو الإعدادات المالية. تم إخفاء الأرصدة وإجماليات الفترة حتى تتاح البيانات.")}</div> : null}
      {profile && hasAnyRole(profile, ["owner"]) ? (
        <div role="note" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <strong>Ledger balance is not freely spendable cash.</strong>
          {" "}Finance transactions do not by themselves prove today's physical cash/bank count, money held by others, or outstanding private loans.
          Before funding a new vending machine, <Link href="/finance/liquidity" className="font-semibold underline underline-offset-2">verify cash, bank and debts</Link>. Recording an owner snapshot does not post income, loan proceeds or rent.
        </div>
      ) : null}

      {params.settingsError ? (
        <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {params.settingsError}
        </div>
      ) : null}
      {params.settingsSaved ? (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          Finance settings saved.
        </div>
      ) : null}
      {transactionsResult.warning || transactionsResult.error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {transactionsResult.error
            ? "No finance transactions loaded. The overview is available, but the ledger query failed while the schema is being repaired."
            : transactionsResult.warning}
        </div>
      ) : null}

      <section className="surface-card mb-6">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {tr("Cash flow period","فترة التدفق النقدي")}
            </div>
            <div className="mt-1 text-sm text-slate-500">
              {tr(periodRange.label, periodRange.period==="last_month"?"الشهر الماضي":periodRange.period==="this_year"?"هذه السنة":periodRange.period==="custom"?"فترة مخصصة":"هذا الشهر")}: <bdi>{periodRange.start} – {periodRange.end}</bdi>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {periodLinks.map((link) => (
              <Link
                key={link.key}
                href={link.href}
                className={
                  periodRange.period === link.key
                    ? "btn-primary"
                    : "btn-secondary"
                }
              >
                {link.label}
              </Link>
            ))}
          </div>
        </div>
        <form className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_auto]">
          <input type="hidden" name="period" value="custom" />
          <input
            name="date_from"
            aria-label={tr("Start date","تاريخ البداية")}
            required
            type="date"
            defaultValue={
              periodRange.period === "custom" ? periodRange.start : ""
            }
            className="field-input"
          />
          <input
            name="date_to"
            aria-label={tr("End date","تاريخ النهاية")}
            required
            type="date"
            defaultValue={
              periodRange.period === "custom" ? periodRange.end : ""
            }
            className="field-input"
          />
          <button
            className={
              periodRange.period === "custom" ? "btn-primary" : "btn-secondary"
            }
          >
            {tr("Apply custom range","تطبيق الفترة")}
          </button>
        </form>
      </section>

      <h2 className="mb-3 text-lg font-semibold text-slate-950">{tr("Current account balances","أرصدة الحسابات الحالية")}</h2>
      <p className="mb-3 text-xs text-slate-600">{tr("All posted activity since the reconciliation cutoff, independent of the selected reporting period.","جميع المعاملات المسجلة بعد تاريخ التسوية، بغض النظر عن فترة التقرير المحددة.")}</p>
      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label={tr("Owner / Anas LYD","حساب المالك — د.ل")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(balances.owner_lyd, "LYD")}
          note="Owner account. Not business profit."
          tone={balances.owner_lyd < 0 ? "negative" : "strong"}
        />
        <StatCard
          label={tr("Owner / Anas USD","حساب المالك — دولار")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(balances.owner_usd, "USD")}
          note="Owner account. Not business profit."
          tone={balances.owner_usd < 0 ? "negative" : "strong"}
        />
        <StatCard
          label={tr("Snacky LYD","حساب سناكي — د.ل")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(balances.snacky_lyd, "LYD")}
          note="Business LYD only"
          tone={balances.snacky_lyd < 0 ? "negative" : "strong"}
        />
        <StatCard
          label={tr("Snacky USD","حساب سناكي — دولار")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(balances.snacky_usd, "USD")}
          note="Business USD only"
          tone={balances.snacky_usd < 0 ? "negative" : "strong"}
        />
      </section>

      {cashBankCount && physicalCashAndBank !== null && cashVsLedgerDifference !== null ? (
        <section className="surface-card mb-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Snacky cash &amp; bank / النقد والمصرف
            </h2>
            <span className="text-xs font-medium text-slate-500">
              Owner-reported count · {cashBankCount.as_of_date}
            </span>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <StatCard
              label="Cash on hand / النقد"
              value={formatFinanceMoney(Number(cashBankCount.cash_on_hand_lyd), "LYD")}
              note="Physically held; owner-reported"
              tone="strong"
            />
            <StatCard
              label="In bank / المصرف"
              value={formatFinanceMoney(Number(cashBankCount.bank_lyd), "LYD")}
              note="Bank balance reported by owner"
            />
            <StatCard
              label="Cash + bank / الإجمالي"
              value={formatFinanceMoney(physicalCashAndBank, "LYD")}
              note="Physical funds only; not income or profit"
              tone="positive"
            />
          </div>
          <p className="mt-4 text-sm text-slate-700">
            Current posted Snacky LYD ledger:{" "}
            <strong>{formatFinanceMoney(balances.snacky_lyd, "LYD")}</strong>.
            {" "}Difference (physical count minus ledger):{" "}
            <strong className={Math.abs(cashVsLedgerDifference) > 0.009 ? "text-amber-800" : "text-emerald-700"}>
              {cashVsLedgerDifference > 0 ? "+" : cashVsLedgerDifference < 0 ? "-" : ""}
              {formatFinanceMoney(Math.abs(cashVsLedgerDifference), "LYD")}
            </strong>.
          </p>
          <p className="mt-2 text-xs text-amber-900">
            This is an append-only owner statement, not a new receipt, revenue, expense,
            or bank transfer. Differences require transaction review, not automatic
            balancing entries. Cash held by others and outstanding debts were not
            reported in this count and are not assumed to be zero.
          </p>
        </section>
      ) : null}

      {!accountReadIncomplete && exchangeRate > 0 ? (
        <WorkspaceDisclosure title="Exchange rate" hint={`1 USD = ${exchangeRate} LYD`}>
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Exchange rate note
          </div>
          <div className="mt-2 text-sm text-slate-700">
            USD conversion is available at 1 USD = {exchangeRate} LYD, but
            balances remain separated by account and currency.
          </div>
        </WorkspaceDisclosure>
      ) : null}

      <h2 className="mb-3 text-lg font-semibold text-slate-950">{tr("Performance for selected period","أداء الفترة المحددة")}</h2>
      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label={tr(`LYD In ${periodRange.suffix}`,"داخل — د.ل")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodMoneyInLyd, "LYD")}
          note="Active LYD inflows only"
          tone="positive"
        />
        <StatCard
          label={tr(`LYD Out ${periodRange.suffix}`,"خارج — د.ل")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodMoneyOutLyd, "LYD")}
          note="Active LYD outflows only"
          tone="negative"
        />
        <StatCard
          label={tr(`LYD Net ${periodRange.suffix}`,"صافي — د.ل")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodNetLyd, "LYD")}
          note="LYD money in minus LYD money out"
          tone={periodNetLyd < 0 ? "negative" : "positive"}
        />
        <StatCard
          label={tr(`LYD Profit ${periodRange.suffix}`,"ربح تشغيلي — د.ل")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodProfitLyd, "LYD")}
          note="Operating profit: tagged salaries counted in their work month; cash stays on payment date. Owner transactions excluded."
          tone={periodProfitLyd < 0 ? "negative" : "positive"}
        />
        <StatCard
          label={tr(`USD In ${periodRange.suffix}`,"داخل — دولار")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodMoneyInUsd, "USD")}
          note="Active USD inflows only"
          tone="positive"
        />
        <StatCard
          label={tr(`USD Out ${periodRange.suffix}`,"خارج — دولار")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodMoneyOutUsd, "USD")}
          note="Active USD outflows only"
          tone="negative"
        />
        <StatCard
          label={tr(`USD Net ${periodRange.suffix}`,"صافي — دولار")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodNetUsd, "USD")}
          note="USD money in minus USD money out"
          tone={periodNetUsd < 0 ? "negative" : "positive"}
        />
        <StatCard
          label={tr(`USD Profit ${periodRange.suffix}`,"ربح تشغيلي — دولار")}
          value={accountReadIncomplete ? "—" : formatFinanceMoney(periodProfitUsd, "USD")}
          note="Operating profit: tagged salaries counted in their work month; cash stays on payment date. Owner transactions excluded."
          tone={periodProfitUsd < 0 ? "negative" : "positive"}
        />
      </section>
      {!accountReadIncomplete && (salaryAllocatedIntoPeriodLyd > 0 || earlierSalaryPaidInPeriodLyd > 0) ? (
        <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          <strong>Payroll work month vs payment date:</strong>
          {salaryAllocatedIntoPeriodLyd > 0 ? (
            <span> {formatFinanceMoney(salaryAllocatedIntoPeriodLyd, "LYD")} of employee costs
              attributed to this work period but paid on another date. </span>
          ) : null}
          {earlierSalaryPaidInPeriodLyd > 0 ? (
            <span> {formatFinanceMoney(earlierSalaryPaidInPeriodLyd, "LYD")} paid during
              this period for earlier work; included in cash outflow here, not profit expense here. </span>
          ) : null}
          <span>Employee work-month allocation is based on the period tagged on each payment.
            Other income and expenses continue to use their actual transaction dates.</span>
        </div>
      ) : null}

      <WorkspaceDisclosure title="Finance Settings" hint="Opening balances, cutoff and exchange rate" open={Boolean(params.settingsError)}>
        <div className="flex flex-col gap-1 border-b border-slate-200 pb-4">
          <p className="text-sm text-slate-500">
            Opening balance is the reconciled account balance on {cutoffDate}.
            Only active ledger rows after that date affect running balances.
          </p>
        </div>
        {accountReadIncomplete ? <p role="status" className="mt-3 text-sm text-rose-900">{tr("Settings cannot be edited until their source values have been loaded.","لا يمكن تعديل الإعدادات حتى يتم تحميل قيمها الأصلية.")}</p> : <form
          action={updateFinanceSettings}
          className="mt-4 grid gap-4 md:grid-cols-3 xl:grid-cols-6 md:items-end"
        >
          <FormField label="Snacky LYD opening">
            <input
              name="opening_balance_snacky_lyd"
              type="number"
              step="0.01"
              defaultValue={
                openingBalanceIsSet
                  ? Number(openingBalances.snacky_lyd ?? 0)
                  : ""
              }
              className="field-input"
            />
          </FormField>
          <FormField label="Snacky USD opening">
            <input
              name="opening_balance_snacky_usd"
              type="number"
              step="0.01"
              defaultValue={
                openingBalanceIsSet
                  ? Number(openingBalances.snacky_usd ?? 0)
                  : ""
              }
              className="field-input"
            />
          </FormField>
          <FormField label="Owner LYD opening">
            <input
              name="opening_balance_owner_lyd"
              type="number"
              step="0.01"
              defaultValue={
                openingBalanceIsSet
                  ? Number(openingBalances.owner_lyd ?? 0)
                  : ""
              }
              className="field-input"
            />
          </FormField>
          <FormField label="Owner USD opening">
            <input
              name="opening_balance_owner_usd"
              type="number"
              step="0.01"
              defaultValue={
                openingBalanceIsSet
                  ? Number(openingBalances.owner_usd ?? 0)
                  : ""
              }
              className="field-input"
            />
          </FormField>
          <FormField label="Opening balance date">
            <input
              name="opening_balance_date"
              type="date"
              defaultValue={settings?.opening_balance_date ?? cutoffDate}
              className="field-input"
            />
          </FormField>
          <FormField label="Reconciliation cutoff">
            <input
              name="reconciliation_cutoff_date"
              type="date"
              defaultValue={cutoffDate}
              className="field-input"
            />
          </FormField>
          <FormField label="USD to LYD rate">
            <input
              name="exchange_rate_usd_to_lyd"
              type="number"
              step="0.0001"
              min="0"
              defaultValue={exchangeRate > 0 ? exchangeRate : ""}
              className="field-input"
            />
          </FormField>
          <input type="hidden" name="default_currency" value={currency} />
          <button className="btn-primary">Save settings</button>
        </form>}
      </WorkspaceDisclosure>

      <section className="mb-6 grid gap-4 md:grid-cols-3">
        <StatCard
          label="Needs Review"
          value={String(reviewCount)}
          note="Imported rows waiting for finance cleanup"
        />
        <StatCard
          label="Confirmed"
          value={String(
            rows.filter((row) => row.review_status === "confirmed").length,
          )}
        />
        <StatCard
          label="Reviewed"
          value={String(
            rows.filter((row) => row.review_status === "reviewed").length,
          )}
        />
      </section>

      {reviewGroups.length ? (
        <section className="surface-card mb-6">
          <div className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Import Review Summary
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Rows waiting for one-by-one confirmation or classification.
              </p>
            </div>
            <SecondaryButton href="/finance/import/review">
              Open row review
            </SecondaryButton>
          </div>
          <div className="mt-4 grid gap-3">
            {buildFinanceClarificationPrompts(reviewGroups)
              .slice(0, 4)
              .map((prompt, index) => (
                <div
                  key={`${prompt}-${index}`}
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
                >
                  {prompt}
                </div>
              ))}
          </div>
        </section>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold text-slate-950">{tr("Recent transactions — all dates","آخر المعاملات — جميع التواريخ")}</h2><Link href="/finance/transactions?sort=transaction_date" className="btn-secondary">{tr("Open ledger","فتح السجل")}</Link></div>
      {!latestRows.length ? (
        <EmptyState
          title="No finance transactions yet"
          body="Import the historical finance file or add a manual money in/out transaction."
        />
      ) : (
        <>
        <MobileCardList>{latestRows.map(row=><MobileRecordCard key={row.id}><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="break-words font-semibold text-slate-950">{row.description || row.transaction_type || row.transaction_kind}</p><bdi className="text-xs text-slate-500">{row.transaction_date}</bdi></div><bdi className={`text-lg font-bold ${amount(row)<0?"text-rose-700":"text-emerald-800"}`}>{formatFinanceMoney(amount(row),row.currency??currency)}</bdi></div><div className="mt-3 grid grid-cols-2 gap-3"><MobileField label={tr("Kind","النوع")}>{row.transaction_kind.replaceAll("_"," ")}</MobileField><MobileField label={tr("Review","المراجعة")}><StatusBadge status={row.needs_review?"needs_review":row.review_status}/></MobileField></div><Link href={`/finance/transactions/${row.id}`} className="btn-secondary mt-3 w-full">{tr("View transaction","عرض المعاملة")}</Link></MobileRecordCard>)}</MobileCardList>
        <DataTable className="hidden md:block"
          headers={[
            "Date",
            "Direction",
            "Kind",
            "Type",
            "Description",
            "Amount",
            "Review",
          ]}
        >
          {latestRows.map((row) => (
            <tr key={row.id}>
              <td>{row.transaction_date}</td>
              <td>
                <StatusBadge status={row.direction.replace("_", " ")} />
              </td>
              <td>{row.transaction_kind.replaceAll("_", " ")}</td>
              <td>{row.transaction_type ?? "-"}</td>
              <td>{row.description ?? "-"}</td>
              <td>
                {formatFinanceMoney(amount(row), row.currency ?? currency)}
              </td>
              <td>
                <StatusBadge
                  status={row.needs_review ? "needs_review" : row.review_status}
                />
              </td>
            </tr>
          ))}
        </DataTable>
        </>
      )}
      <div className="mt-4">
        <Link href="/finance/transactions" className="link-secondary">
          Open all transactions
        </Link>
      </div>
    </>
  );
}
