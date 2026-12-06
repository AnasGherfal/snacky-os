"use client";

import Image from "next/image";
import Link from "next/link";
import { Menu, UserCircle } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useLanguage } from "@/components/I18nProvider";
import { NotificationCenter } from "@/components/NotificationCenter";
import { appModuleLabels, getAppModuleKey } from "@/components/app-navigation";
import type { Dictionary, SupportedLocale } from "@/lib/i18n";
import { companyHubEnabled, companyRoles } from "@/lib/company-hub";
import { AppRole, canExecuteRoutes, hasAnyRole } from "@/lib/authz";

type TopbarProfile = {
  id: string;
  full_name: string;
  role: AppRole;
  roles?: AppRole[] | null;
};

const titleKeys: Record<string, keyof Dictionary["nav"]> = {
  "/dashboard": "dashboard",
  "/sales": "sales",
  "/products-dashboard": "productsDashboard",
  "/machines-dashboard": "machinesDashboard",
  "/inventory-dashboard": "inventoryDashboard",
  "/reports": "reports",
  "/admin": "admin",
  "/refills": "refillRecommendations",
  "/routes": "routes",
  "/operator": "operatorView",
  "/operator/issues": "issues",
  "/warehouse/pick-lists": "pickLists",
  "/machines": "machines",
  "/locations": "locations",
  "/locations-pipeline": "locationsPipeline",
  "/machine-slots": "machinePlanograms",
  "/inventory": "storageInventory",
  "/restock-priority": "restockPriority",
  "/inventory/movements": "movements",
  "/purchases": "purchases",
  "/products": "products",
  "/suppliers": "suppliers",
  "/vms-import": "vmsImport",
  "/vms-mappings": "productMapping",
  "/finance": "financeOverview",
  "/finance/import": "financeImport",
  "/finance/review": "financeImport",
  "/finance/import/review": "financeImport",
  "/finance/transactions": "financeTransactions",
  "/finance/cleanup": "financeCleanup",
  "/finance/reports": "financeReports",
  "/cash-collections": "cashCollections",
  "/issues": "issues",
  "/team": "team",
  "/settings": "settings",
  "/install": "install",
  "/account": "account",
};

export function Topbar({ profile, onMenuClick, showMobileMenu = true }: { profile: TopbarProfile; onMenuClick?: () => void; showMobileMenu?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const { locale, dictionary, setLocale } = useLanguage();
  const titleKey = titleKeys[pathname];
  const moduleKey = getAppModuleKey(pathname);
  const moduleTitle = moduleKey ? appModuleLabels[moduleKey][locale] : null;
  const directTitle = pathname === "/operator/performance" ? (locale === "ar" ? "الأداء والخصومات" : "Performance & deductions")
    : pathname === "/operator/money" ? (locale === "ar" ? "حسابي المالي" : "My finances")
    : pathname === "/my-day"
    ? locale === "ar" ? "مهامي اليوم" : "My Work Today"
    : pathname === "/investor" || pathname.startsWith("/investor/")
    ? locale === "ar" ? "بوابة المستثمر" : "Investor Portal"
    : pathname === "/finance/growth-decisions"
      ? locale === "ar" ? "قرارات النمو" : "Growth Decisions"
      : pathname === "/finance/investors"
        ? locale === "ar" ? "المستثمرون" : "Investors"
        : pathname === "/locations-pipeline"
          ? locale === "ar" ? "الجهات والزيارات" : "Leads & Visits"
          : pathname === "/issues"
            ? locale === "ar" ? "مشاكل العملاء" : "Customer Issues"
            : null;
  const routeTitle = /^\/operator\/routes\/[^/]+\/stops\//.test(pathname) ? (locale === "ar" ? "تعبئة الماكينة" : "Machine visit")
    : /^\/operator\/routes\/[^/]+\/pick-list/.test(pathname) ? (locale === "ar" ? "استلام المخزون" : "Route pickup")
    : /^\/operator\/routes\/[^/]+/.test(pathname) ? (locale === "ar" ? "الجولة" : "Route")
    : pathname === "/routes/new" ? (locale === "ar" ? "جولة جديدة" : "New route")
    : /^\/routes\/[^/]+/.test(pathname) ? (locale === "ar" ? "الجولات" : "Routes")
    : null;
  const topbarTitle = directTitle ?? routeTitle ?? (titleKey ? dictionary.nav[titleKey] : moduleTitle ?? dictionary.app.name) ?? dictionary.app.name;
  const nextLocale: SupportedLocale = locale === "ar" ? "en" : "ar";
  const nextLocaleLabel = nextLocale === "ar" ? dictionary.language.arabic : dictionary.language.english;
  const routeAlerts = canExecuteRoutes(profile);
  const companyUpdates = companyHubEnabled && hasAnyRole(profile, companyRoles);
  // Personal alerts never grant access to the related work; pages retain their own authorization.
  const canSeeNotifications = true;

  const logout = async () => {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/login");
      router.refresh();
    }
  };

  return (
    <header className="sticky top-0 z-30 shrink-0 border-b border-slate-200 bg-white px-3 py-2 md:px-7">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {showMobileMenu ? <button
            type="button"
            onClick={onMenuClick}
            className="inline-flex h-11 w-10 shrink-0 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 md:hidden"
            aria-label={dictionary.shell.openNavigation}
          >
            <Menu className="h-5 w-5" />
          </button> : null}
          <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-full bg-white md:hidden">
            <Image src="/brand/snacky-logo.png" alt="" fill sizes="32px" className="object-contain" />
          </div>
          <div className="min-w-0">
            <div title={topbarTitle} className="break-words text-sm font-semibold leading-tight text-slate-900 sm:text-base">{topbarTitle}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {canSeeNotifications ? (
            <div>
              <NotificationCenter key={profile.id} routeAlerts={routeAlerts} companyUpdates={companyUpdates} compact />
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => setLocale(nextLocale)}
            className="inline-flex h-11 min-w-10 items-center justify-center rounded-lg px-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 sm:hidden"
            aria-label={`${dictionary.shell.switchLanguage}: ${nextLocaleLabel}`}
          >
            <span lang={nextLocale}>{nextLocale === "ar" ? "ع" : "EN"}</span>
          </button>
          <Link
            href="/account"
            className="inline-flex h-11 w-10 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 sm:hidden"
            aria-label={dictionary.shell.account}
          >
            <UserCircle className="h-5 w-5" />
          </Link>
          <Link href="/account" aria-label={dictionary.shell.account} className="hidden max-w-48 items-center gap-2 rounded-lg px-2 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 sm:inline-flex">
            <UserCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="truncate">{profile.full_name || dictionary.shell.account}</span>
          </Link>
          <div className="hidden w-fit rounded-lg border border-slate-200 bg-slate-50 p-1 sm:inline-flex" aria-label={dictionary.shell.switchLanguage}>
            <button
              type="button"
              onClick={() => setLocale("en")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${locale === "en" ? "brand-selected" : "text-slate-600 hover:bg-white"}`}
            >
              {dictionary.language.english}
            </button>
            <button
              type="button"
              onClick={() => setLocale("ar")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${locale === "ar" ? "brand-selected" : "text-slate-600 hover:bg-white"}`}
            >
              {dictionary.language.arabic}
            </button>
          </div>
          <button type="button" onClick={logout} disabled={loggingOut} className="hidden min-h-11 items-center rounded-lg px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 sm:inline-flex disabled:opacity-60">
            {loggingOut ? dictionary.shell.signingOut : dictionary.shell.logout}
          </button>
        </div>
      </div>
    </header>
  );
}
