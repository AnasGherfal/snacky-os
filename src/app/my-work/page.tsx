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
    <CrmQuickIssueAction/>
    {staff&&process.env.SNACKY_OPS_DESK==="1"?<Link className="btn-secondary" href="/issues#monitor">{tr("Machine watch","متابعة الماكينات")}</Link>:null}
    {staff?<section className="rounded-2xl border border-emerald-900 bg-emerald-950 p-4 text-white sm:p-5" aria-label={tr('Customer relations workspace','مساحة علاقات العملاء')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{tr('Daily work desk','مكتب العمل اليومي')}</h1>
        <Link className="inline-flex min-h-11 items-center rounded-lg bg-amber-300 px-4 text-sm font-bold text-emerald-950"
          href="/locations-pipeline?status=interested&scope=all&window=all">
          {tr('Review interested leads','متابعة الجهات المهتمة')}
        </Link>
      </div>
      <nav className="mt-2 flex flex-wrap gap-2" aria-label={tr('Customer relations','علاقات العملاء')}>
        <Link className="inline-flex min-h-11 items-center justify-center rounded-lg bg-white px-3 py-2 text-center text-sm font-semibold text-emerald-950" href="#crm-work-queue">{tr('Work queue','قائمة العمل')}</Link>
        <Link className="inline-flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/issues">{tr('Customer cases','بلاغات العملاء')}</Link>
        <Link className="inline-flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/locations-pipeline">{tr('New locations','الجهات الجديدة')}</Link>
        <Link className="inline-flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/relationships">{tr('Existing sites','المواقع الحالية')}</Link>
        <Link className="inline-flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/relationships/obligations">{tr('Rent & payments','الإيجار والدفعات')}</Link>
        {profile&&hasAnyRole(profile,['owner','admin','crm'])?<Link className="inline-flex min-h-11 items-center justify-center rounded-lg border border-emerald-700 px-3 py-2 text-center text-sm font-semibold text-white" href="/my-work/notes">{tr('Management notes','ملاحظات الإدارة')}</Link>:null}
      </nav>
    </section>:null}
    <Suspense fallback={<p role="status" className="surface-card text-sm text-slate-600">{tr('Loading work queue…','جارٍ تحميل قائمة العمل…')}</p>}><CrmWorkspace section="work" searchParams={params} priorityContent={<Suspense fallback={null}><CrmLeadFocusOverview/></Suspense>}/></Suspense>
    <section id="crm-location-overview" className="scroll-mt-4">
      <Suspense fallback={null}><CrmRelationshipOverview/></Suspense>
    </section>
  </div>;
}
