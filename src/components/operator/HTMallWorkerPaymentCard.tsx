"use client";
import { useEffect,useRef,useState,type FormEvent } from "react";
type Payment={id:string;amount:number;payee:string;note?:string;recordedAt:string};
export function HTMallWorkerPaymentCard({routeId,stopId,machineId,refreshKey=""}:{routeId:string;stopId:string;machineId:string;refreshKey?:string}) {
  const eligible=machineId==="91ddbc7e-8ea1-44c0-b0dc-82e4883a1836";
  const endpoint=`/api/operator/routes/${routeId}/stops/${stopId}/cash`;
  const [allowed,setAllowed]=useState(false),[payment,setPayment]=useState<Payment|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [amount,setAmount]=useState(""),[payee,setPayee]=useState(""),[note,setNote]=useState("");
  const requestId=useRef<string|null>(null);
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    if(!eligible)return;
    let active=true;setLoading(true);setAllowed(false);setError("");
    fetch(endpoint,{cache:"no-store"}).then(async r=>{const d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||"تعذر تحميل سجل الدفع");if(active){setAllowed(Boolean(d.workerPaymentAllowed));setPayment(d.workerPayment??null);}}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[eligible,endpoint,refreshKey,reload]);
  if(!eligible)return null;
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(busy||!allowed)return;
    setBusy(true);setError("");
    try{
      requestId.current??=crypto.randomUUID();
      const r=await fetch(endpoint,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({amount,payee,note,requestId:requestId.current}),cache:"no-store"});
      const d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||"تعذر حفظ الدفع");
      setPayment(d.workerPayment);setAllowed(false);
    }catch(e){setError(e instanceof Error?e.message:"تعذر الحفظ");}finally{setBusy(false);}
  }
  if(loading)return <p className="text-sm text-slate-500" dir="rtl">جارٍ تحميل سجل دفع العمال...</p>;
  if(!allowed&&!payment&&!error)return null;
  return <section dir="rtl" className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
    <h3 className="font-bold text-slate-950">HT Mall — نقد من الماكينة لدفع العمال</h3>
    <p className="text-sm text-slate-700">سجّل فقط المبلغ المدفوع فعلياً للعمال من نقد الماكينة قبل إغلاق الكيس. لا تسجل أي مبلغ من مالك الشخصي أو مبلغ ما زال في الكيس. يظهر في المطابقة للمراجعة الإدارية.</p>
    {payment?<div className="rounded-lg bg-white p-3 text-sm"><strong>{Number(payment.amount).toFixed(2)} د.ل</strong><p>المستلم: {payment.payee}</p>{payment.note?<p>{payment.note}</p>:null}<p className="text-xs text-slate-500">تم تسجيله — بانتظار مراجعة الإدارة.</p></div>:allowed?<form onSubmit={save} className="space-y-3">
      <label className="block text-sm font-semibold">المبلغ الإجمالي (د.ل)<input className="field-input" type="number" min="0.01" max="100000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)} disabled={busy}/></label>
      <label className="block text-sm font-semibold">اسم العامل أو المستلمين<input className="field-input" required minLength={2} maxLength={160} value={payee} onChange={e=>setPayee(e.target.value)} disabled={busy}/></label>
      <label className="block text-sm font-semibold">تفاصيل الدفع (اختياري)<textarea className="field-input" maxLength={500} value={note} onChange={e=>setNote(e.target.value)} disabled={busy}/></label>
      <button type="submit" className="btn-primary min-h-11 w-full" disabled={busy}>{busy?"جارٍ الحفظ":"تسجيل مبلغ دفع العمال"}</button>
    </form>:null}
    {error?<div role="alert" className="text-sm text-rose-800">{error}<button type="button" onClick={()=>setReload(x=>x+1)} className="btn-secondary mt-2">إعادة التحقق</button></div>:null}
  </section>;
}
