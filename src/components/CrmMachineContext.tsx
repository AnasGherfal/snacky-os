'use client';

import { useEffect, useState } from 'react';
import { crmHref, issueCategories } from '@/lib/crm-workspace';
import { machineConnectionLabel } from '@/lib/machine-connection-state';
import type { machineContext } from '@/lib/crm-machine-context';

export function CrmMachineContext({machineId,ar}:{machineId:string;ar:boolean}) {
  const [result,setResult]=useState<ReturnType<typeof machineContext>|null>();
  const tr=(en:string,arabic:string)=>ar?arabic:en;
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try {
        const response=await fetch('/api/crm/issue-duplicates?view=machine&machine_id='+encodeURIComponent(machineId),
          {signal:controller.signal,cache:'no-store'});
        const data=await response.json();
        if(!controller.signal.aborted)setResult(response.ok&&data?.ok?data:null);
      }catch{if(!controller.signal.aborted)setResult(null);}
    }
    void load();
    return ()=>controller.abort();
  },[machineId]);
  const date=(value:string)=>new Date(value).toLocaleString(ar?'ar-LY':'en-GB',{
    timeZone:'Africa/Tripoli',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'
  });
  if(result===undefined)return <p role="status">{tr('Checking machine…','جارٍ التحقق من الماكينة…')}</p>;
  const xy=result?.connection;
  const labels:Record<string,string>={
    assigned:tr('Field task assigned','تم إسناد المهمة الميدانية'),
    queue:tr('Awaiting operator','بانتظار مشغّل'),
    verify:tr('Field work complete · verify recovery','اكتمل العمل الميداني · تحقق من عودة الخدمة'),
    unknown:tr('Assignment unavailable','تعذّر التحقق من الإسناد'),
    none:tr('No visible open field task','لا توجد مهمة ميدانية مفتوحة ظاهرة')
  };
  return <aside aria-live="polite" className="space-y-2 rounded-xl border border-slate-300 bg-slate-50 p-3 text-sm text-slate-950">
    <p className="font-semibold">{xy?machineConnectionLabel(xy.state,ar).label:tr('XY status unavailable','حالة XY غير متاحة')}
      {xy?.reportedAt && <> · <bdi>{date(xy.reportedAt)}</bdi></>}</p>
    {xy?.state==='online'&&<p>{tr('Connection alone cannot confirm dispensing.','الاتصال وحده لا يؤكد خروج المنتج.')}</p>}
    {!result?.reports?<p>{tr('Could not check open reports.','تعذّر التحقق من البلاغات المفتوحة.')}</p>:
      !result.reports.length?<p>{tr('No open reports visible.','لا تظهر بلاغات مفتوحة.')}</p>:<>
        <p>{tr('Check existing reports before requesting another visit.','راجع البلاغات قبل طلب زيارة أخرى.')}</p>
        {result.reports.map(report=>{
          const category=issueCategories.find(([key])=>key===report.category);
          return <a key={report.id} href={crmHref('issue',report.id)} target="_blank" rel="noopener noreferrer"
            className="block min-h-11 border-t border-slate-300 py-2 text-slate-950">
            <span className="font-semibold underline">{category?.[ar?2:1]??tr('Open report','فتح البلاغ')} ↗</span>
            {' · '}<bdi>{date(report.created)}</bdi><br/>{labels[report.field]}
          </a>;
        })}
        {result.more&&<a className="inline-flex min-h-11 items-center underline" target="_blank" rel="noopener noreferrer"
          href={'/issues?machine_id='+encodeURIComponent(machineId)}>{tr('All machine reports','كل بلاغات الماكينة')}</a>}
      </>}
  </aside>;
}
