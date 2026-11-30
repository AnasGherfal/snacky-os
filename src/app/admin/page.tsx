import { WorkspaceDisclosure } from "@/components/ui";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getCurrentProfile } from "@/lib/auth";
import { hasRole, isOwnerAdminRole } from "@/lib/authz";
import {getServerI18n} from "@/lib/i18n/server";

const adminLinks = [
  {
    title: "Owner Operations / متابعة العمليات",
    href: "/admin/operations",
    description: "Read-only follow-up for cash handovers, buying, storage counts, customer issues and team notification readiness.",
  },
  {
    title: "Admin Tools",
    href: "/admin/tools",
    description:
      "Recover stuck routes, reconcile ledgers, manage VMS import state, and refresh dashboards.",
  },
  {
    title: "Diagnostics",
    href: "/admin/diagnostics",
    description:
      "Pilot-readiness checks for environment, Supabase, imports, and core table counts.",
  },
  {
    title: "Finance Health",
    href: "/admin/finance-health",
    description:
      "Audit ledger schema drift, transaction counts, and purchase/cash finance sync gaps.",
  },
  {
    title: "System Health",
    href: "/admin/system-health",
    description:
      "See failed imports, finance sync gaps, stuck routes, missing product costs, and unmapped VMS records in one place.",
  },
  {
    title: "Route Recommendation Health",
    href: "/admin/route-recommendation-debug",
    description:
      "Trace stock imports into latest stock rows, refill recommendations, and the rows visible on route creation.",
  },
  {
    title: "Team",
    href: "/team",
    description: "Users, roles, operator accounts, and access status.",
  },
  {
    title: "Photo Cleanup / تنظيف الصور",
    href: "/admin/photo-cleanup",
    description: "Owner-only permanent cleanup of machine and compressor proof images older than 30 days.",
  },
  {
    title: "Settings",
    href: "/settings",
    description: "Business settings and operating configuration.",
  },
  {
    title: "XY VMS API",
    href: "/admin/vms-api",
    description:
      "Sync Xingyuan machines, products, stock, and status server-side.",
  },
  {
    title: "VMS Import",
    href: "/vms-import",
    description: "Upload stock or sales CSV files from the vending system.",
  },
  {
    title: "VMS Data Sources",
    href: "/vms-import/sources",
    description:
      "View imported files, dashboard usage, original uploads, and safe disable/restore/reprocess controls.",
  },
  {
    title: "KPI Definitions",
    href: "/admin/kpi-definitions",
    description:
      "Reference definitions for VMS sales, profit, velocity, NSM, variance, and growth metrics.",
  },
  {
    title: "Historical Route Deduction",
    href: "/admin/historical-route-deduction",
    description:
      "Preview and apply one-time storage deductions for old manually recorded route/refill data.",
  },
  {
    title: "Product Mapping",
    href: "/vms-mappings",
    description: "Connect VMS product names to Snacky products.",
  },
  {
    title: "Activity Log",
    href: "/activity",
    description: "Audit user actions and operational changes.",
  },
  {
    title: "Storage Locations",
    href: "/storage-locations",
    description: "Manage storage rooms and stockholding locations.",
  },
  {
    title: "Suppliers",
    href: "/suppliers",
    description: "Supplier records used by purchases and product setup.",
  },
];

export default async function AdminPage() {
  const profile = await getCurrentProfile();
  if (!isOwnerAdminRole(profile)) redirect("/unauthorized");

  const {locale}=await getServerI18n(),ar=locale==="ar",tr=(en:string,arabic:string)=>ar?arabic:en;
  const links=adminLinks.filter(item=>item.href!=="/admin/photo-cleanup"||hasRole(profile,"owner"));
  const sections=[
    {title:tr("Manage the business","إدارة العمل"),paths:["/admin/operations","/team","/settings","/storage-locations","/suppliers"]},
    {title:tr("Machine data & integrations","بيانات الماكينات والربط"),paths:["/admin/vms-api","/vms-import","/vms-import/sources","/vms-mappings"]},
    {title:tr("Advanced audit & repair","التدقيق والإصلاح المتقدم"),paths:["/admin/system-health","/admin/finance-health","/activity","/admin/tools","/admin/diagnostics","/admin/route-recommendation-debug","/admin/kpi-definitions","/admin/historical-route-deduction","/admin/photo-cleanup"]},
  ];
  const localized:Record<string,string>={
    "/admin/operations":"متابعة العمليات","/team":"الفريق","/settings":"الإعدادات","/storage-locations":"مواقع التخزين","/suppliers":"الموردون","/admin/vms-api":"ربط XY","/vms-import":"استيراد البيانات","/vms-import/sources":"مصادر البيانات","/vms-mappings":"مطابقة المنتجات","/admin/system-health":"سلامة النظام","/admin/finance-health":"سلامة المالية","/activity":"سجل النشاط","/admin/tools":"أدوات الإدارة","/admin/diagnostics":"التشخيص","/admin/route-recommendation-debug":"تشخيص توصيات الجولة","/admin/kpi-definitions":"تعريفات المؤشرات","/admin/historical-route-deduction":"تسوية الجولات التاريخية","/admin/photo-cleanup":"تنظيف الصور"
  };
  const renderLinks=(paths:string[])=> <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{paths.flatMap(path=>links.filter(item=>item.href===path)).map(item=><Link key={item.href} href={item.href} className="surface-card block transition hover:border-emerald-400">
    <div className="flex items-center justify-between gap-2"><span className="font-semibold text-slate-900">{ar?localized[item.href]??item.title:item.title.split(" / ")[0]}</span><span aria-hidden="true" className="text-slate-400">{ar?"←":"→"}</span></div>
    {!ar?<p className="mt-1 text-xs leading-5 text-slate-600">{item.description}</p>:null}
  </Link>)}</div>;
  return <>
    <PageHeader title={tr("Administration","الإدارة")} subtitle={tr("Manage people, business settings and machine integrations.","إدارة الفريق وإعدادات العمل وربط الماكينات.")}/>
    <div className="space-y-5">
      <section><h2 className="mb-2 text-base font-semibold">{sections[0].title}</h2>{renderLinks(sections[0].paths)}</section>
      <WorkspaceDisclosure title={sections[1].title} hint={tr("Sync, imports and product mapping","المزامنة والاستيراد ومطابقة المنتجات")}>{renderLinks(sections[1].paths)}</WorkspaceDisclosure>
      <WorkspaceDisclosure title={sections[2].title} hint={tr("Use only when investigating or repairing a specific issue","للتدقيق أو إصلاح مشكلة محددة")}>{renderLinks(sections[2].paths)}</WorkspaceDisclosure>
    </div>
  </>;
}
