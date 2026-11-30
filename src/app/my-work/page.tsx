import {Suspense} from 'react';
import Link from 'next/link';
import {getCurrentProfile} from '@/lib/auth';
import {hasAnyRole} from '@/lib/authz';
import {getServerI18n} from '@/lib/i18n/server';
import {CrmWorkspace,type CrmSearchParams} from '@/components/CrmWorkspace';
import {CrmQuickIssueAction} from '@/components/CrmQuickIssueAction';
import {CrmLeadFocusOverview} from '@/components/CrmLeadFocusOverview';
import {CrmRelationshipOverview} from '@/components/CrmRelationshipOverview';
export const dynamic='force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<CrmSearchParams>}) {
  const params=await searchParams;
  const profile=await getCurrentProfile();
  const {locale}=await getServerI18n(),ar=locale==='ar',tr=(en:string,arabic:string)=>ar?arabic:en;
  const staff=Boolean(profile?.active_status==='active'&&hasAnyRole(profile,['owner','admin','supervisor','crm']));
  return <div className="min-w-0 space-y-4" dir={ar?'rtl':'ltr'}>
    {staff?<section className="rounded-2xl border border-emerald-900 bg-emerald-950 p-4 text-white sm:p-5" aria-label={tr('Customer relations workspace','مساحة علاقات العملاء')}>
      <p className="text-xs font-bold text-amber-300">SNACKY · {tr('CUSTOMER RELATIONS','علاقات العملاء')}</p>
      <h1 className="mt-1 text-xl font-bold sm:text-2xl">{tr('Daily work desk','مكتب العمل اليومي')}</h1>
      <p className="mt-1 max-w-2xl text-sm leading-6 text-emerald-100">{tr('Handle customer cases, move opportunities forward and keep existing locations supported.','تابع بلاغات العملاء والفرص الجديدة وحافظ على خدمة المواقع الحالية.')}</p>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Link className="flex min-h-11 items-center justify-center rounded-lg bg-white px-3 py-2 text-center text-sm font-semibold text-emerald-950" href="#crm-work-queue">{tr('Work queue','قائمة العمل')}</Link>
        <Link className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/issues">{tr('Customer cases','بلاغات العملاء')}</Link>
        <Link className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/locations-pipeline">{tr('New locations','الجهات الجديدة')}</Link>
        <Link className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/relationships">{tr('Existing sites','المواقع الحالية')}</Link>
        <Link className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/relationships/obligations">{tr('Rent & payments','الإيجار والدفعات')}</Link>
        {profile&&hasAnyRole(profile,['owner','admin','crm'])?<Link className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/my-work/notes">{tr('Management notes','ملاحظات الإدارة')}</Link>:null}
      </div>
    </section>:null}
    <CrmQuickIssueAction/>
    <Suspense fallback={<p role="status" className="surface-card text-sm text-slate-600">{tr('Loading work queue…','جارٍ تحميل قائمة العمل…')}</p>}><CrmWorkspace section="work" searchParams={params} priorityContent={<Suspense fallback={null}><CrmLeadFocusOverview/></Suspense>}/></Suspense>
    <section id="crm-location-overview" className="scroll-mt-4">
      <Suspense fallback={null}><CrmRelationshipOverview/></Suspense>
    </section>
  </div>;
}
