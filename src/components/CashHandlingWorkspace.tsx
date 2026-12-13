'use client';

import { CashChangeNotesSummary } from "@/components/cash/CashChangeNotesSummary";
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useI18n } from '@/components/I18nProvider';
import {
  cashActionLabels, cashStateLabels, cashError, cashReceiptMatches, validateCashCommand, cashReferenceMissing,
  isUnnumberedCashReference, summarizeDeclaredRemoval,
  type CashAction, type CashBox, type CashCommand, type CashReceipt, type CashWorkspace,
} from '@/lib/cash-handover';
import styles from './CashHandlingWorkspace.module.css';
import { prepareCashPhoto } from '@/lib/cash-photo';
import { currentLibyaCashMonth } from '@/lib/cash-current-period';

const subscribeHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

function browserState(storageKey: string) {
  const selected = new URL(window.location.href).searchParams.get('id');
  try {
    const saved = sessionStorage.getItem(storageKey);
    const pending = saved ? validateCashCommand(JSON.parse(saved)) : null;
    return { selected: pending ? pending.collection_id : selected, pending, memoryOnly: false };
  } catch { return { selected, pending: null, memoryOnly: true }; }
}

export function CashHandlingWorkspace({ userId, defaultSafeLabel = 'Safe A' }: { userId: string; defaultSafeLabel?: string }) {
  const hydrated = useSyncExternalStore(subscribeHydration, clientSnapshot, serverSnapshot);
  const { locale } = useI18n();
  return hydrated ? <CashHandlingClient key={userId} userId={userId} defaultSafeLabel={defaultSafeLabel} />
    : <p role="status">{locale === 'ar' ? 'جارٍ تحميل سجلات النقد…' : 'Loading cash records…'}</p>;
}

function CashHandlingClient({ userId, defaultSafeLabel }: { userId: string; defaultSafeLabel: string }) {
  const storageKey = `snacky.cash-handover.pending.v1.${userId}`;
  const [initial] = useState(() => browserState(storageKey));
  const { locale } = useI18n(), ar = locale === 'ar';
  const text = (en: string, arabic: string) => ar ? arabic : en;
  const [view, setView] = useState<CashWorkspace | null>(null);
  const [status, setStatus] = useState('open'), [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(initial.selected), [action, setAction] = useState<CashAction | null>(null);
  const [pending, setPending] = useState<CashCommand | null>(initial.pending), [receipt, setReceipt] = useState<CashReceipt | null>(null);
  const [error, setError] = useState(initial.pending ? 'uncertain' : ''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [memoryOnly, setMemoryOnly] = useState(initial.memoryOnly);
  const photo = useRef<File | null>(null), sequence = useRef(0), saving = useRef(false);
  const load = useCallback(() => {
    const seq = ++sequence.current;
    const params = new URLSearchParams({ status, offset: String(offset) }); if (selected) params.set('id', selected);
    return fetch(`/api/cash-handling?${params}`, { cache: 'no-store', signal: AbortSignal.timeout(20000) })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || !body.ok || body.data?.me !== userId) throw Error(body.code ?? 'unavailable');
        return body.data as CashWorkspace;
      })
      .then(data => { if (seq === sequence.current) setView(data); })
      .catch(e => { if (seq === sequence.current) { setView(null); setError(e instanceof Error && ['denied', 'invalid'].includes(e.message) ? e.message : 'unavailable'); } })
      .finally(() => { if (seq === sequence.current) setLoading(false); });
  }, [selected, status, offset, userId]);
  useEffect(() => { void load(); return () => { sequence.current += 1; }; }, [load]);
  function keep(command: CashCommand | null) {
    setPending(command);
    try { if (command) sessionStorage.setItem(storageKey, JSON.stringify(command)); else sessionStorage.removeItem(storageKey); }
    catch { setMemoryOnly(true); }
  }
  async function send(command: CashCommand, retry = false) {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError(''); setReceipt(null);
    if (!retry) keep(command);
    try {
      let body: BodyInit, headers: HeadersInit = {};
      if (command.action === 'dropoff' && photo.current) {
        try { photo.current = await prepareCashPhoto(photo.current); } catch { setError('photo'); return; }
        const form = new FormData(); form.set('command', JSON.stringify(command)); form.set('photo', photo.current); body = form;
      } else { body = JSON.stringify(command); headers = { 'Content-Type': 'application/json' }; }
      const response = await fetch('/api/cash-handling', { method: 'POST', headers, body, signal: AbortSignal.timeout(25000) });
      const result = await response.json();
      if (!response.ok || !cashReceiptMatches(command, result)) {
        const code = typeof result.code === 'string' ? result.code : 'uncertain';
        setError(code);
        // Known database rejections are rolled back. Transport errors and photo
        // retries keep the exact immutable command, including its request UUID.
        if (!result.retryable && ['denied', 'invalid', 'conflict'].includes(code)) { keep(null); setAction(null); await load(); }
        return;
      }
      keep(null); setReceipt(result); setAction(null); photo.current = null; await load();
    } catch { setError('uncertain'); }
    finally { saving.current = false; setBusy(false); }
  }
  function management(kind: 'enable' | 'counter', payload: CashCommand['payload']) {
    const explanation = kind === 'enable'
      ? text(payload.enabled ? 'Enable new cash handovers? Existing routes and legacy cash records are unchanged.' : 'Pause new handovers? Boxes already enrolled can still be completed.', payload.enabled ? 'تفعيل تسليم النقد الجديد؟ لن تتغير المسارات أو سجلات النقد السابقة.' : 'إيقاف التسليمات الجديدة؟ يمكن إكمال العلب المسجلة بالفعل.')
      : text(payload.enabled ? 'Grant counting permission only? This does not grant Finance access.' : 'Remove counting permission? Picked-up boxes remain recorded and need an owner takeover.', payload.enabled ? 'منح صلاحية العد فقط؟ لا تمنح هذه الصلاحية الوصول إلى المالية.' : 'إلغاء صلاحية العد؟ تبقى العلب المستلمة مسجلة وتحتاج إلى استلام عهدتها من المالك.');
    if (!window.confirm(explanation)) return;
    void send(validateCashCommand({ request_id: crypto.randomUUID(), collection_id: null, action: kind, revision: 0, payload }));
  }
  function open(id: string | null) {
    if (pending || busy) return;
    setLoading(true); setSelected(id); setAction(null); setError(''); setReceipt(null);
    window.history.replaceState(null, '', id ? `/cash-handling?id=${encodeURIComponent(id)}` : '/cash-handling');
  }
  function submit(event: FormEvent<HTMLFormElement>, box: CashBox) {
    event.preventDefault(); if (!action || pending || busy || cashReferenceMissing(box)) return;
    if (isUnnumberedCashReference(box.bag) && ['dropoff','pickup','direct_pickup','takeover'].includes(action)) {
      setError('invalid'); return;
    }
    const form = new FormData(event.currentTarget), get = (key: string) => String(form.get(key) ?? '').trim();
    // Never turn amounts entered by the collector at removal into a
    // physical count. The counter enters the actual sealed-box total.
    const payload: CashCommand['payload'] = action === 'assign' ? { assigned_to: get('assigned_to') }
      : action === 'dropoff' ? { assigned_to: get('assigned_to'), storage_location: get('storage_location'), seal_condition: get('seal_condition'), notes: get('notes') }
      : action === 'deliver' ? { delivery_location: get('delivery_location'), notes: get('notes') }
      : action === 'count' ? { amount: get('amount'), cash_location: get('cash_location') }
      : { confirm_bag_id: get('confirm_bag_id'), seal_condition: get('seal_condition'), notes: get('notes') };
    try {
      const command = validateCashCommand({ request_id: crypto.randomUUID(), collection_id: box.id, action, revision: box.revision, payload });
      void send(command);
    } catch { setError('invalid'); }
  }
  function date(value: string | null) {
    return value ? new Intl.DateTimeFormat(ar ? 'ar-LY' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Tripoli' }).format(new Date(value)) : '—';
  }
  const locked = busy || Boolean(pending), box = selected ? view?.rows.find(r => r.id === selected) : null;
  const declaredRemoval = box ? summarizeDeclaredRemoval(box.machines) : null;
  const currentMonthStartMs = Date.parse(currentLibyaCashMonth().startTimestamp);
  // Historical uncounted records remain available under History, but do not
  // appear as current cash action cards.
  const currentCashRows = (view?.rows ?? []).filter(r =>
    status === 'all' || Date.parse(r.collected_at) >= currentMonthStartMs);
  const olderRowReached = status !== 'all' && (view?.rows ?? []).some(r =>
    Date.parse(r.collected_at) < currentMonthStartMs);
  const label = (a: CashAction) => cashActionLabels[a][ar ? 1 : 0];
  const boxReferenceLabel = (value: CashBox) => cashReferenceMissing(value)
    ? text('Not recorded', 'غير مسجل')
    : isUnnumberedCashReference(value.bag)
      ? text('Unnumbered bag · internal reference only', 'كيس بدون رقم مطبوع · مرجع داخلي فقط')
      : value.bag;

  return <section className={styles.workspace} dir={ar ? 'rtl' : 'ltr'} data-testid="cash-handling">
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>{text('SNACKY · TEAM OPERATIONS', 'سناكي · عمليات الفريق')}</p>
        <h1>{text('Cash', 'النقدية')}</h1>
        <p>{text('Any assigned operator removes and deposits · authorized recipient verifies · authorized counter counts. Numbered bags use their printed seal. Unnumbered bags use the machine, pickup time and photos, with physical seal verification marked unavailable.', 'الأكياس المرقمة تُطابق برقم الختم؛ الأكياس غير المرقمة تُتبع بالماكينة ووقت السحب والصور، ويظهر أن رقم الختم غير متوفر دون ادعاء وجود تلف أو اختلاف.')}</p></div>
      <div className={styles.buttons}><Link className={styles.secondary} href="/cash-handling/deposit">{text('Deposit cash bags', 'إيداع الأكياس في الخزنة')}</Link>{view?.owner ? <><Link className={styles.primary} href="/cash-collections/count">{text('Count current cash', 'عدّ نقدية هذا الشهر')}</Link><Link className={styles.secondary} href="/cash-collections/pilot">{text("Refill cash pilot", "إعدادات النقدية عند التعبئة")}</Link><Link className={styles.secondary} href="/cash-collections/refills">{text("Refill cash audit", "سجل نقدية التعبئة")}</Link><Link className={styles.secondary} href="/cash-collections/timeline">{text("Machine cash intervals", "فترات السحب والنقص")}</Link><Link className={styles.secondary} href="/cash-handling/receive">{text("Verify bags & count", "استلام وعدّ الأكياس")}</Link><Link className={styles.secondary} href="/cash-collections?status=counted">{text("Review counted cash vs XY", "مطابقة النقدية مع XY")}</Link></> : null}{view?.can_remove ? <Link className={styles.secondary} href="/cash-handling?collect=1">{text('Record machine collection', 'تسجيل سحب من آلة')}</Link> : null}
        <button className={styles.secondary} disabled={busy} onClick={() => { setError(''); setLoading(true); void load(); }}>{text('Refresh', 'تحديث')}</button></div>
    </header>
    <p className={styles.privacy}>{text('Cash handling does not grant access to company balances or the Finance dashboard.', 'تسليم وعد النقد لا يمنح الوصول إلى أرصدة الشركة أو لوحة المالية.')}</p>
    <div className={styles.notice} role="note">
      <strong>{text('One connected cash-box workflow · No cash amount at pickup', 'مسار نقدية واحد متصل · بدون إدخال مبالغ عند السحب')}</strong>
      <p>{text('1. Collector: remove cash from one machine, photograph the closed bag, then deposit it in locked storage.', '١. المشغّل: اسحب النقدية من ماكينة واحدة، وصوّر الكيس المغلق، ثم أودعه في الخزنة المخصصة. لا تخترع رقم ختم.')}</p>
      <p>{text('2. Authorized courier: verify the printed seal, or compare machine/time and both photos for unnumbered bags; never treat the latter as a verified seal.', '٢. المستلم: طابق رقم الختم إذا كان مطبوعاً. للكيس غير المرقم طابق الماكينة والوقت والصورتين وسجل غياب الختم للمراجعة.')}</p>
      <p>{text('3. Owner: only after physically receiving the same sealed box, confirm receipt in Cash. You may leave it pending until you are there and ready to count. Enter the actual amount once after counting.', '٣. المالك: بعد استلام نفس العلبة فعلياً تأكد من الاستلام في النقدية. تقدر تتركها معلّقة حتى تكون موجود ومستعد للعد، وبعدها تدخل المبلغ الحقيقي مرة واحدة.')}</p>
    </div>
    {error ? <div role="alert" className={styles.error}>{cashError(error, ar)}</div> : null}
    {memoryOnly ? <p className={styles.notice}>{text('This browser could not preserve the retry locally. Keep this page open until saving is confirmed.', 'تعذر حفظ طلب الإعادة في المتصفح. لا تغلق الصفحة حتى يتأكد الحفظ.')}</p> : null}
    {pending ? <section className={styles.pending} aria-label={text('Unconfirmed action', 'إجراء غير مؤكد')}>
      <h2>{text('Check the saved action before doing anything else', 'تحقق من الطلب المحفوظ قبل أي إجراء آخر')}</h2>
      <p>{label(pending.action)}{pending.action === 'count' ? <> · <bdi>{String(pending.payload.amount)} LYD</bdi></> : null}</p>
      <p className={styles.hint}>{text('Retry recovers the original receipt or submits the same action once. It does not create a new cash entry.', 'إعادة المحاولة تسترجع الإيصال الأصلي أو تسجل الإجراء نفسه مرة واحدة. لا تنشئ قيداً نقدياً جديداً.')}</p>
      {pending.action === 'dropoff' ? <label>{text('Reattach the same storage photo only if requested', 'أعد إرفاق صورة المخزن نفسها عند طلبها')}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => { photo.current = e.target.files?.[0] ?? null; }} /></label> : null}
      <button className={styles.primary} disabled={busy} onClick={() => void send(pending, true)}>{busy ? text('Checking…', 'جارٍ التحقق…') : text('Retry the saved request', 'إعادة الطلب المحفوظ')}</button>
    </section> : null}
    {receipt ? <div role="status" className={styles.success}>
      <strong>{receipt.action === 'count' ? text('Count saved and posted to Snacky Finance', 'تم حفظ العد وتسجيله في مالية سناكي') : text('Action recorded', 'تم تسجيل الإجراء')}</strong>
      {receipt.amount ? <div className={styles.amount}><bdi>{receipt.amount} LYD</bdi></div> : null}
      <p className={styles.hint}>{text('Receipt', 'الإيصال')}: <bdi>{receipt.request_id}</bdi></p>
      {receipt.action === 'count' ? <p>{text('VMS comparison can follow later. The cash still remains with the recorded custodian or at the location entered.', 'يمكن مطابقة VMS لاحقاً. يبقى النقد بعهدة المسؤول أو في الموقع المسجل.')}</p> : null}
    </div> : null}
    {loading ? <p role="status" className={styles.hint}>{text('Loading cash records…', 'جارٍ تحميل سجلات النقد…')}</p> : null}
    {!view && !loading ? <button className={styles.secondary} onClick={() => void load()}>{text('Reload cash handling', 'إعادة تحميل تسليم النقد')}</button> : null}
    {view ? <>
      {!view.enabled ? <div className={styles.notice}>{text('New handovers are paused. Existing enrolled boxes can still be completed. The original cash workflow remains available.', 'التسليمات الجديدة متوقفة. يمكن إكمال العلب المسجلة بالفعل. مسار النقد السابق ما زال متاحاً.')}</div> : null}
      {view.owner && !selected ? <details className={styles.settings}><summary>{text('Owner controls · counting access and pilot', 'إعدادات المالك · صلاحية العد والتشغيل')}</summary>
        <p>{text('Give an employee counting permission here, not the Finance role. Permissions already granted through other roles are not removed.', 'امنح الموظف صلاحية العد هنا، وليس دور المالية. الصلاحيات الممنوحة عبر أدوار أخرى لا تُلغى تلقائياً.')}</p>
        <button className={styles.secondary} disabled={locked} onClick={() => management('enable', { enabled: !view.enabled })}>{view.enabled ? text('Pause new handovers', 'إيقاف التسليمات الجديدة') : text('Enable new handovers', 'تفعيل التسليمات الجديدة')}</button>
        <div className={styles.people}>{view.people.map(person => <div key={person.id} className={styles.person}><div><strong>{person.name}</strong><p className={styles.hint}>{person.owner ? text('Owner / admin', 'مالك / مدير') : person.can_count ? text('Counting enabled', 'صلاحية العد مفعلة') : text('Counting not enabled', 'صلاحية العد غير مفعلة')}</p>{person.finance_access ? <p className={styles.warning}>{text('Existing role already has Finance access.', 'الدور الحالي يمنح الوصول إلى المالية بالفعل.')}</p> : null}</div>{!person.owner ? <button className={styles.secondary} disabled={locked} onClick={() => management('counter', { user_id: person.id, enabled: !person.enabled })}>{person.enabled ? text('Remove counting', 'إلغاء صلاحية العد') : text('Allow counting', 'السماح بالعد')}</button> : null}</div>)}</div>
      </details> : null}
      {!selected ? <>
        <nav className={styles.tabs} aria-label={text('Cash queue', 'قائمة النقد')}>{[['open', 'Needs action', 'تحتاج إجراء'], ['counted', 'Counted', 'تم العد'], ['all', 'History', 'السجل']].map(([value, en, arabic]) =>
          <button key={value} disabled={locked} aria-current={status === value ? 'page' : undefined} onClick={() => { setLoading(true); setStatus(value); setOffset(0); setError(''); }}>{text(en, arabic)}</button>)}</nav>
        {status !== 'all' ? <p className={styles.notice}>{text("Showing only this month’s removals. Older records remain in History, not today’s waiting-for-count list.", "تظهر سحوبات الشهر الحالي فقط. السجلات القديمة محفوظة في تبويب السجل، وليست ضمن النقدية التي تنتظر العد اليوم.")}</p> : null}
        <div className={styles.queueHeader}><h2>{view.owner ? text('Team cash boxes', 'علب نقد الفريق') : text('My cash boxes', 'علب النقد الخاصة بي')}</h2><span>{status === 'all' ? view.total : currentCashRows.length} {text(status === 'all' ? 'records' : 'current records loaded', status === 'all' ? 'سجلاً' : 'سجلات الشهر المحمّلة')}</span></div>
        {!currentCashRows.length && !loading ? <div className={styles.empty}><h3>{text('No boxes in this view', 'لا توجد علب في هذا العرض')}</h3><p>{text('Collected boxes and boxes assigned to you will appear here. No money is added by assigning or moving a box.', 'تظهر هنا العلب التي جمعتها أو أُسندت إليك. الإسناد أو نقل العلبة لا يضيف أي مبلغ.')}</p></div> : null}
        <div className={styles.grid}>{currentCashRows.map(row => <article key={row.id} className={styles.card}>
          <div className={styles.cardTop}><span className={styles.badge}>{(cashStateLabels[row.state] ?? [row.state, row.state])[ar ? 1 : 0]}</span>{row.seal_exception ? <span className={styles.warning}>{isUnnumberedCashReference(row.bag)
            ? text('Unnumbered bag · photo verification needed', 'كيس بدون رقم مطبوع · يحتاج مطابقة الصور')
            : text('Seal exception', 'ملاحظة على الختم')}</span> : null}</div>
          <h3>{row.machines.map(m => m.location || m.name).join(' · ') || text('Cash collection', 'تحصيل نقد')}</h3>
          <p className={styles.boxId}>{text('Box / seal', 'العلبة / الختم')} <bdi>{boxReferenceLabel(row)}</bdi></p>
          {row.state === 'dropped' ? <p className={styles.hint}>{text('NEXT: Authorized courier picks up from storage', 'التالي: المسؤول المخوّل يستلم من المخزن')}</p> : null}
          {row.state === 'picked_up' ? <p className={styles.hint}>{text('NEXT: Assigned courier delivers; owner has not received the bag yet', 'التالي: المسؤول المخوّل يسلّم الكيس، والمالك لم يستلمه بعد')}</p> : null}
          {row.state === 'delivered' ? <p className={styles.hint}>{text('NEXT: Owner physically receives and confirms — counting may wait', 'التالي: المالك يستلم ويؤكد، ويمكن تأجيل العد')}</p> : null}
          <dl className={styles.facts}><div><dt>{text('Collector', 'المحصّل')}</dt><dd>{row.collector ?? '—'}</dd></div><div><dt>{text('Coordinator', 'المسؤول')}</dt><dd>{row.assignee ?? text('Not assigned', 'غير مسند')}</dd></div>
            <div><dt>{text('Collected', 'وقت السحب')}</dt><dd>{date(row.collected_at)}</dd></div><div><dt>{text('Storage', 'المخزن')}</dt><dd>{row.storage ?? '—'}</dd></div></dl>
          {row.amount !== null ? <p className={styles.amount}><bdi>{row.amount} LYD</bdi></p> : null}
          {row.assignee && !row.assignee_active && row.state !== 'counted' ? <p className={styles.warning}>{text('Coordinator inactive. Owner action required.', 'المسؤول غير مفعل. يلزم إجراء من المالك.')}</p> : null}
          <button className={styles.secondary} disabled={locked} onClick={() => open(row.id)}>{cashReferenceMissing(row) ? text('Review existing record', 'مراجعة السجل السابق') : text('Open box', 'فتح العلبة')}</button>
        </article>)}</div>
        <nav className={styles.buttons} aria-label={text('Queue pages', 'صفحات القائمة')}>
          {offset > 0 ? <button disabled={locked} className={styles.secondary} onClick={() => setOffset(Math.max(0, offset - 25))}>{text('Previous', 'السابق')}</button> : null}
          {offset + 25 < view.total && !olderRowReached ? <button disabled={locked} className={styles.secondary} onClick={() => setOffset(offset + 25)}>{text('Next', 'التالي')}</button> : null}
        </nav>
      </> : <>
        <button className={styles.secondary} disabled={locked} onClick={() => open(null)}>{text('Back to cash boxes', 'العودة إلى علب النقد')}</button>
        {box ? <article className={styles.detail}>
          <span className={styles.badge}>{(cashStateLabels[box.state] ?? [box.state, box.state])[ar ? 1 : 0]}</span>
          <h2>{box.machines.map(m => m.location || m.name).join(' · ') || text('Cash collection', 'تحصيل نقد')}</h2>
          <p className={styles.boxId}>{text('Box / seal', 'العلبة / الختم')}: <bdi>{boxReferenceLabel(box)}</bdi></p>
          <p className={styles.hint}>{text('Collection reference', 'مرجع التحصيل')}: <bdi>{box.id}</bdi></p>
          {cashReferenceMissing(box) ? <div className={styles.notice} role="note" data-testid="cash-reference-review">
            <strong>{text('Physical box reference not recorded', 'رقم العلبة الفعلي غير مسجل')}</strong>
            <p>{text('This earlier record is not evidence of a newly collected box. Assignment, handover and counting are unavailable here. Ask the owner to review the existing cash record; do not invent a box number or create another collection.', 'هذا السجل السابق لا يثبت وجود علبة جُمعت الآن. لا يمكن إسناده أو تسليمه أو عده من هذه الصفحة. اطلب من المالك مراجعة سجل النقد الأصلي؛ لا تخترع رقماً للعلبة ولا تنشئ تحصيلاً آخر.')}</p>
          </div> : null}
          {isUnnumberedCashReference(box.bag) ? <div className={styles.notice} role="note">
            <strong>{text('No physical numbered seal', 'كيس بدون رقم ختم مطبوع')}</strong>
            <p>{text('The electronic reference tracks the original collection only. Match the machine, time, and photographs. Seal verification remains an exception.', 'المعرف الإلكتروني يتتبع سجل السحب فقط، وليس رقماً على الكيس. طابق الماكينة والوقت والصور، ويظل غياب الختم بحاجة مراجعة.')}</p>
            {box.actions.includes('dropoff') ? <Link className={styles.secondary} href={`/cash-handling/deposit?id=${box.id}`}>{text('Deposit unnumbered bag', 'إيداع كيس غير مرقّم')}</Link> : null}
            {box.actions.some(a => ['pickup','direct_pickup','takeover'].includes(a)) ? <Link className={styles.secondary} href={`/cash-handling/receive?id=${box.id}`}>{text('Physically receive & review', 'استلام فعلي مع مراجعة الصور')}</Link> : null}
          </div> : null}
          {box.amount !== null ? <p className={styles.amount}><bdi>{box.amount} LYD</bdi></p> : null}
          {view.owner || view.can_count ? <CashChangeNotesSummary notes={box.changeNotes} counted={box.amount===null?null:Number(box.amount)} locale={locale} /> : null}
          {declaredRemoval && declaredRemoval.knownCount > 0 ? <section className={styles.machineAmounts} aria-label={text('Unverified removal declarations', 'مبالغ السحب غير المتحقق منها')}>
            <div className={styles.machineAmountsHeader}>
              <div>
                <h3>{text('Amounts recorded at removal · NOT counted', 'المبالغ المسجلة وقت السحب · ليست عداً فعلياً')}</h3>
                <p className={styles.hint}>{text('Earlier declarations are not proof of the cash inside. Count the sealed box independently; do not copy these amounts.', 'هذه مبالغ صُرّح بها سابقاً وليست إثباتاً للنقد الموجود. عدّ العلبة بنفسك ولا تنقل هذه المبالغ.')}</p>
              </div>
              <div>
                <span className={styles.hint}>{declaredRemoval.complete ? text('Declared total · unverified', 'الإجمالي المصرّح به · غير مؤكد') : text('Known subtotal · incomplete', 'المجموع المعروف · غير مكتمل')}</span>
                <strong className="block"><bdi>{(declaredRemoval.subtotalCents / 100).toFixed(2)} LYD</bdi></strong>
              </div>
            </div>
            <details>
              <summary className={styles.hint}>{text('Review earlier per-machine declarations', 'عرض المبالغ المصرّح بها لكل ماكينة')}</summary>
              <div className={styles.machineAmountRows}>
                {box.machines.map((machine, index) => <div key={machine.id ?? `${machine.name}-${index}`} className={styles.machineAmountRow}>
                  <div><strong>{machine.location || machine.name}</strong>{machine.location ? <span>{machine.name}</span> : null}</div>
                  <bdi>{declaredRemoval.centsByMachine[index] !== null ? `${(declaredRemoval.centsByMachine[index]! / 100).toFixed(2)} LYD` : text('Not recorded / unverified', 'غير مسجل أو غير مؤكد')}</bdi>
                </div>)}
              </div>
            </details>
          </section> : null}
          <dl className={styles.facts}><div><dt>{text('Collector', 'المحصّل')}</dt><dd>{box.collector ?? '—'}</dd></div><div><dt>{text('Coordinator', 'المسؤول')}</dt><dd>{box.assignee ?? '—'}</dd></div>
            <div><dt>{text('Current custodian', 'المسؤول عن العهدة')}</dt><dd>{cashReferenceMissing(box) ? text('Not verified', 'غير مؤكد') : box.custodian ?? box.collector ?? '—'}</dd></div><div><dt>{text('Recorded cash location', 'موقع النقد المسجل')}</dt><dd>{box.cash_location ?? box.delivery_location ?? box.storage ?? '—'}</dd></div></dl>
          {box.state === 'dropped' ? <p className={styles.notice}>{text('The collector recorded the box in storage. The assigned courier must check the seal and acknowledge physical pickup.', 'المشغل سجّل وضع العلبة في المخزن. المندوب المكلّف يراجع الختم ورقم العلبة ويؤكد الاستلام الفعلي.')}</p> : null}
          {box.state === 'picked_up' ? <p className={styles.notice}>{text('The courier holds the sealed cash box. Transport it to the owner location and record delivery. It has NOT yet been received by the owner.', 'العلبة المختومة بعهدة المندوب. انقلها لموقع المالك وسجّل التوصيل. لم يؤكد المالك استلامها بعد.')}</p> : null}
          {box.state === 'received' ? <p className={styles.notice}>{text('Owner has the sealed box; count it when ready.', 'العلبة المختومة مع المالك ويمكن عدّها لاحقاً.')}</p> : null}
          {box.state === 'delivered' ? <p className={styles.notice}>{text('Courier marked this bag delivered. The owner must check its seal and confirm actual receipt before counting.', 'المسؤول سجّل توصيل الكيس. على المالك التأكد من الختم واستلام الكيس فعلياً قبل العد.')}</p> : null}
          {box.delivery_location ? <p className={styles.hint}>{text('Courier delivery location', 'موقع توصيل المندوب')}: {box.delivery_location} · {date(box.delivered_at)}</p> : null}
          {box.seal_exception ? (
            isUnnumberedCashReference(box.bag)
              ? <p className={styles.notice}>{text('No printed seal number was available. Review photographs and custody facts; this does NOT assert a damaged or mismatched seal.', 'لا يوجد رقم ختم مطبوع. راجع الصور وسجل السحب والاستلام؛ هذا لا يعني أن الختم تالف أو غير مطابق.')}</p>
              : <p className={styles.error}>{text('Seal exception recorded. Count the actual money; owner review is still required.', 'تم تسجيل ملاحظة على الختم. يُعد المبلغ الفعلي، وتبقى مراجعة المالك مطلوبة.')}</p>
          ) : null}
          {box.evidence_url ? <a className={styles.secondary} href={box.evidence_url} target="_blank" rel="noreferrer noopener">{text('View storage photo', 'عرض صورة المخزن')}</a> : box.deposited_at ? <p className={styles.hint}>{text('Refresh to load the private storage photo.', 'حدّث الصفحة لتحميل صورة المخزن الخاصة.')}</p> : null}
          {!action && !cashReferenceMissing(box) ? <div className={styles.buttons}>{box.actions.filter(a => !isUnnumberedCashReference(box.bag) || !['dropoff','pickup','direct_pickup','takeover'].includes(a)).map(a => <button className={a === 'count' || a === 'pickup' || a === 'dropoff' ? styles.primary : styles.secondary} key={a} disabled={locked} onClick={() => { setAction(a); setError(''); }}>{label(a)}</button>)}</div> : null}
          {action && !cashReferenceMissing(box) && box.actions.includes(action) && !pending ? <form className={styles.form} onSubmit={e => submit(e, box)} key={`${box.id}-${action}-${box.revision}`}>
            <h3>{label(action)}</h3>
            <fieldset disabled={locked}>
              {['assign', 'dropoff'].includes(action) ? <label>{text('Responsible courier / cash coordinator', 'المسؤول عن نقل النقدية')}
                {action === 'dropoff' && box.assigned_to ? <><input type="hidden" name="assigned_to" value={box.assigned_to} /><span>{box.assignee}</span></> : <select name="assigned_to" defaultValue={box.assigned_to ?? ''} required><option value="">{text('Choose an authorized person', 'اختر شخصاً مخولاً')}</option>{view.counters.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select>}</label> : null}
              {action === 'dropoff' ? <>
                <p className={styles.hint}>{text('Choose an authorized person for pickup. Save this only after the collector deposits the sealed bag in the specified safe. It is not proof of receipt.', 'اختار الشخص المخوّل بالاستلام، ثم سجّل الإيداع بعد وضع الكيس المختوم داخل الخزنة. هذا ليس إثبات استلام الطرف الآخر.')}</p>
                <p className={styles.hint}>{text('Record this only after leaving the sealed box in the designated secure place. This is not a receipt by another employee.', 'سجّل ذلك بعد وضع العلبة المختومة في المكان الآمن المحدد. هذا ليس تأكيد استلام من موظف آخر.')}</p>
                <label>{text('Exact storage / safe location', 'موقع المخزن / الخزنة بالتحديد')}<input name="storage_location" required minLength={2} maxLength={180} defaultValue={defaultSafeLabel} /></label>
                <label>{text('Photo of the box in storage', 'صورة العلبة في المخزن')}<input type="file" accept="image/jpeg,image/png,image/webp" required onChange={e => { photo.current = e.target.files?.[0] ?? null; }} /></label>
              </> : null}
              {action === 'deliver' ? <>
                <p className={styles.hint}>{text('Authorized courier: record delivery of the sealed bag. This does not mean the owner accepted or counted it.', 'المسؤول المخوّل: سجّل وصول الكيس المختوم. هذا لا يعني استلام المالك أو عدّ المبلغ.')}</p>
                <label>{text('Exact delivery location', 'موقع تسليم العلبة بالتحديد')}<input name="delivery_location" required minLength={2} maxLength={180} placeholder={text('Owner counting location / secure handoff', 'مكان عدّ المالك / نقطة التسليم الآمنة')} /></label>
              </> : null}
              {action === 'takeover' ? <p className={styles.hint}>{text('Owner: ONLY confirm receipt after you are physically present, have checked the seal ID, and have the box in your custody. You can count it later.', 'المالك: أكّد الاستلام فقط لما تكون موجود فعلياً وتراجع رقم الختم وتستلم العلبة بيدك. تقدر تعد النقد لاحقاً.')}</p> : null}
              {['pickup', 'direct_pickup', 'takeover'].includes(action) ? <label>{text('Enter the reference on the physical box / seal', 'اكتب الرقم الموجود على العلبة / الختم')}<input name="confirm_bag_id" autoComplete="off" required maxLength={120} /></label> : null}
              {['dropoff', 'pickup', 'direct_pickup', 'takeover', 'deliver'].includes(action) ? <>
                <label>{text('Seal condition', 'حالة الختم')}<select name="seal_condition" defaultValue="intact"><option value="intact">{text('Intact', 'سليم')}</option><option value="broken">{text('Broken', 'مفتوح / مكسور')}</option><option value="mismatch">{text('Reference mismatch', 'الرقم غير مطابق')}</option></select></label>
                <label>{text('Notes · required for an exception or owner receipt', 'ملاحظات · مطلوبة عند وجود ملاحظة أو استلام المالك')}<textarea name="notes" maxLength={1000} rows={3} required={action === 'takeover'} /></label>
              </> : null}
              {action === 'count' ? <>
                <p className={styles.notice}>{text('Physically count the cash in this sealed box before submitting. Previous amounts recorded at removal and XY estimates are NOT cash counts.', 'عدّ النقد الموجود في العلبة المختومة فعلياً قبل الحفظ. المبالغ المسجلة وقت السحب وتقديرات XY ليست عداً للنقد.')}</p>
                <label>{text('Actual cash physically counted · LYD', 'إجمالي النقد المعدود فعلياً · دينار')}<input name="amount" inputMode="decimal" autoComplete="off" dir="ltr" pattern="(0|[1-9][0-9]{0,7})(\.[0-9]{1,2})?" required placeholder="0.00" /></label>
                <p className={styles.hint}>{text('Enter one actual counted box total, even when several machines shared the box. Never invent a per-machine breakdown. Reconcile with removal declarations and XY separately afterward.', 'أدخل إجمالي العلبة الذي عدَدته فعلياً حتى لو احتوت نقداً من عدة ماكينات. لا تخمّن حصة كل ماكينة. تتم المقارنة مع السحب وXY بشكل منفصل لاحقاً.')}</p>
                <label>{text('Where is the counted cash now?', 'أين يوجد النقد بعد العد؟')}<input name="cash_location" required minLength={2} maxLength={180} defaultValue={defaultSafeLabel} placeholder={text('For example: storage safe, shelf A', 'مثال: خزنة المخزن، الرف أ')} /></label>
              </> : null}
              <label className={styles.checkbox}><input type="checkbox" required />{action === 'count'
                ? text('I physically counted this box and entered the real total, not a copied removal declaration.', 'أؤكد أنني عددت نقد العلبة فعلياً وأدخلت المبلغ الحقيقي، وليس مبلغاً منقولاً من سجل السحب.')
                : text('I confirm this describes what I physically did and checked.', 'أؤكد أن هذا يطابق ما قمت به وتحققت منه فعلياً.')}</label>
              <div className={styles.buttons}><button className={styles.primary} type="submit">{action === 'count' ? text('Confirm count & record once', 'تأكيد العد والتسجيل مرة واحدة') : text('Confirm action', 'تأكيد الإجراء')}</button><button type="button" className={styles.secondary} onClick={() => setAction(null)}>{text('Cancel', 'إلغاء')}</button></div>
            </fieldset>
          </form> : null}
          <section className={styles.timeline}><h3>{text('Custody history', 'سجل العهدة')}</h3><ol>
            <li><strong>{cashReferenceMissing(box) ? text('Earlier collection record', 'سجل تحصيل سابق') : text('Collected from machine', 'تم السحب من الآلة')}</strong><p>{box.collector} · {date(box.collected_at)}</p></li>
            {!box.deposited_at && box.storage && box.state !== 'collected' && box.state !== 'assigned' ? <li><strong>{text('Earlier storage record', 'سجل المخزن السابق')}</strong><p>{box.storage}</p></li> : null}
            {box.events.map(e => <li key={e.id}><strong>{label(e.action)}</strong><p>{e.by} · {date(e.at)}</p>{e.detail.location ? <p>{e.detail.location}</p> : null}{e.detail.notes ? <p>{e.detail.notes}</p> : null}</li>)}
          </ol></section>
          {view.owner ? <Link className={styles.secondary} href={`/cash-collections/${box.id}`}>{text('Open owner reconciliation', 'فتح مطابقة النقد للمالك')}</Link> : null}
        </article> : null}
      </>}
    </> : null}
  </section>;
}
