"use client";

import Link, { useLinkStatus } from "next/link";
import { useMemo, useState } from "react";
import { useLanguage } from "@/components/I18nProvider";

export type ModuleTab = {
  label: string;
  labelAr?: string;
  href: string;
  exact?: boolean;
  match?: string[];
  group?: string;
  groupAr?: string;
  advanced?: boolean;
  action?: boolean;
};

function pathnameFromHref(href: string) {
  return href.split("?")[0]?.split("#")[0] || href;
}

function normalizePath(path: string) {
  const clean = pathnameFromHref(path);
  if (clean.length > 1 && clean.endsWith("/")) return clean.slice(0, -1);
  return clean || "/";
}

function pathMatchScore(currentPath: string, tab: ModuleTab) {
  const current = normalizePath(currentPath);
  const candidates = [tab.href, ...(tab.match ?? [])].map(normalizePath);
  let score = -1;

  for (const candidate of candidates) {
    const exactMatch = current === candidate;
    const prefixMatch = current.startsWith(`${candidate}/`);
    const matches = tab.exact ? exactMatch : exactMatch || prefixMatch;
    if (!matches) continue;
    score = Math.max(score, candidate.length + (exactMatch ? 10000 : 0));
  }

  return score;
}

function TabPendingIndicator() {
  const { pending } = useLinkStatus();

  return (
    <span
      aria-hidden="true"
      className={`h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--snacky-primary)] transition-opacity ${pending ? "animate-pulse opacity-100" : "opacity-0"}`}
    />
  );
}

export function ModuleTabs({
  tabs,
  currentPath,
  currentSearch = "",
  moduleName,
  moduleNameAr,
}: {
  tabs: ModuleTab[];
  currentPath: string;
  currentSearch?: string;
  moduleName: string;
  moduleNameAr?: string;
}) {
  const { locale } = useLanguage();
  const [optimisticNavigation, setOptimisticNavigation] = useState<{ href: string; path: string; search: string } | null>(null);
  const [moreSearch, setMoreSearch] = useState("");
  const optimisticHref = optimisticNavigation?.path === currentPath && optimisticNavigation.search === currentSearch
    ? optimisticNavigation.href
    : null;
  const activePath = optimisticHref ?? currentPath;
  const primaryTabs = tabs.filter(tab => !tab.advanced && !tab.action).slice(0, 4);
  const extraTabs = tabs.filter(tab => !primaryTabs.includes(tab));
  const activeIndex = useMemo(() => {
    let bestIndex = -1;
    let bestScore = -1;
    tabs.forEach((tab, index) => {
      const score = pathMatchScore(activePath, tab);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });
    return bestIndex;
  }, [activePath, tabs]);

  if (!tabs.length) return null;

  const displayModuleName = locale === "ar" && moduleNameAr ? moduleNameAr : moduleName;
  const activeTab = tabs[activeIndex];
  const extraTabActive = Boolean(activeTab && !primaryTabs.includes(activeTab));
  const displayActiveLabel = activeTab ? (locale === "ar" && activeTab.labelAr ? activeTab.labelAr : activeTab.label) : displayModuleName;
  const needle = moreSearch.trim().toLocaleLowerCase();
  const matchesMoreSearch = (tab: ModuleTab) =>
    !needle || [tab.label, tab.labelAr, tab.group, tab.groupAr]
      .some((label) => String(label ?? "").toLocaleLowerCase().includes(needle));
  const activeAdvanced = activeIndex >= 0 && Boolean(tabs[activeIndex]?.advanced);
  const renderMoreItems = (items: ModuleTab[]) => items.map((tab, index) => {
    const active = tabs[activeIndex] === tab;
    const group = tab.group ?? "Other tools";
    const previousGroup = items[index - 1]?.group ?? "Other tools";
    return (
      <div key={`${tab.label}-${tab.href}`}>
        {index === 0 || group !== previousGroup ? (
          <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {locale === "ar" ? (tab.groupAr ?? "أدوات أخرى") : group}
          </div>
        ) : null}
        <Link
          href={tab.href}
          prefetch={false}
          aria-current={active ? "page" : undefined}
          onClick={(event) => {
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
            setOptimisticNavigation({ href: tab.href, path: currentPath, search: currentSearch });
            setMoreSearch("");
            event.currentTarget.closest("details[data-module-menu]")?.removeAttribute("open");
          }}
          className={`block rounded-lg px-3 py-2.5 text-sm transition ${
            active
              ? "bg-emerald-50 font-semibold text-emerald-950"
              : "text-slate-700 hover:bg-slate-50 hover:text-slate-950"
          }`}
        >
          {locale === "ar" && tab.labelAr ? tab.labelAr : tab.label}
        </Link>
      </div>
    );
  });

  const renderMenu = (menuItems: ModuleTab[]) => {
    const primaryMoreItems = menuItems.filter(tab=>!tab.advanced&&matchesMoreSearch(tab));
    const advancedMoreItems = menuItems.filter(tab=>tab.advanced&&matchesMoreSearch(tab));
    return <>
      {menuItems.length > 6 ? <label className="block p-2">
        <span className="sr-only">{locale === "ar" ? "ابحث عن صفحة" : "Find a page"}</span>
        <input type="search" value={moreSearch} onChange={event=>setMoreSearch(event.target.value)} placeholder={locale==="ar"?"ابحث عن صفحة…":"Find a page…"} className="field-input w-full" autoComplete="off"/>
      </label>:null}
      {renderMoreItems(primaryMoreItems)}
      {advancedMoreItems.length ? (needle ? renderMoreItems(advancedMoreItems) : <details key={activeAdvanced?"active-advanced":"closed-advanced"} open={activeAdvanced ? true : undefined} className="mt-2 rounded-lg border border-slate-100 bg-slate-50/70">
        <summary className="cursor-pointer px-3 py-3 text-xs font-semibold text-slate-600">{locale==="ar"?"إعدادات ومراجعة متقدمة":"Advanced setup & diagnostics"} ({advancedMoreItems.length})</summary>
        <div className="border-t border-slate-100 bg-white pb-1">{renderMoreItems(advancedMoreItems)}</div>
      </details>) : null}
      {!primaryMoreItems.length&&!advancedMoreItems.length?<p className="px-3 py-4 text-sm text-slate-500">{locale==="ar"?"لا توجد صفحات مطابقة":"No matching pages"}</p>:null}
    </>;
  };

  return (
    <nav aria-label={locale==="ar"?`تنقل ${displayModuleName}`:`${moduleName} navigation`} className="relative min-w-0">
      {/* On phones a single page selector replaces the clipped, horizontally scrolling tabs. */}
      <details key={`phone:${currentPath}:${currentSearch}`} data-module-menu className="relative md:hidden">
        <summary aria-label={locale==="ar"?"اختر صفحة القسم":"Choose section page"} className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0"><span className="block text-[11px] font-medium text-slate-500">{displayModuleName}</span><span className="block break-words text-sm font-bold text-slate-900">{displayActiveLabel}</span></span>
          <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-[var(--snacky-accent)]">{locale==="ar"?"الصفحات":"Pages"} <span aria-hidden="true">⌄</span></span>
        </summary>
        <div className="absolute inset-x-0 top-full z-40 mt-1 max-h-[min(58dvh,28rem)] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-2 shadow-lg">{renderMenu(tabs)}</div>
      </details>
      <div className="hidden min-w-0 items-stretch border-b border-slate-200 md:flex">
        <div role="tablist" aria-label={`${moduleName} tabs`} className="flex min-w-0 flex-1 flex-wrap items-stretch gap-1">
          {primaryTabs.map(tab=>{
            const active=activeTab===tab;
            return <Link key={`${tab.label}-${tab.href}`} href={tab.href} prefetch={true}
              onClick={event=>{if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)return;setOptimisticNavigation({href:tab.href,path:currentPath,search:currentSearch});}}
              role="tab" aria-selected={active} aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-11 items-center gap-1 border-b-2 px-3 py-2 text-sm transition ${active?"border-[var(--snacky-accent)] font-semibold text-[var(--snacky-accent)]":"border-transparent font-medium text-slate-600 hover:text-slate-950"}`}>
              {locale==="ar"&&tab.labelAr?tab.labelAr:tab.label}<TabPendingIndicator/>
            </Link>;
          })}
        </div>
        {extraTabs.length?<details key={`desktop:${currentPath}:${currentSearch}`} data-module-menu className="relative ms-2 shrink-0">
          <summary aria-label={locale==="ar"?"المزيد من الصفحات":"More pages"} className={`flex min-h-11 cursor-pointer list-none items-center gap-1 border-b-2 px-3 py-2 text-sm font-semibold [&::-webkit-details-marker]:hidden ${extraTabActive?"border-[var(--snacky-accent)] text-[var(--snacky-accent)]":"border-transparent text-slate-600"}`}>
            <span className="max-w-40 truncate">{extraTabActive?displayActiveLabel:(locale==="ar"?"المزيد":"More")}</span><span aria-hidden="true">⌄</span>
          </summary>
          <div className="absolute end-0 top-full z-40 mt-1 max-h-[min(65vh,30rem)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-lg">{renderMenu(extraTabs)}</div>
        </details>:null}
      </div>
    </nav>
  );
}
