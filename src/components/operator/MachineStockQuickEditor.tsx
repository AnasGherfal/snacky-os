"use client";

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/components/I18nProvider";
import { ProductThumbnail } from "@/components/ProductThumbnail";
import { machineSelectionVisibility, selectionDisplayCode } from "@/lib/xy-machine-layout-groups";
import { hasXyAssignedProduct, type XyLayoutEvidence } from "@/lib/xy-layout-evidence";

export type QuickMachineSlot = {
  slotCode: string;
  productName: string;
  imageUrl?: string | null;
  currentQty: number;
  capacity: number;
  vmsProductId: string | null;
  priceLyd?: number | null;
  productId?: string | null;
  liveStockKnown?: boolean;
  sourceState?: "live" | "last_imported" | "unverified";
};

export type QuickMachineRow = {
  rowIndex: number;
  slots: QuickMachineSlot[];
};

function units(value: number) {
  return Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
}

/**
 * Machine stock is not the same as route pickup/refill stock:
 * entering 7 here means "this physical vending selection ends with 7".
 * The physical refill count stays in the separate operator-bag flow.
 */
export function MachineStockQuickEditor({
  rows,
  focusRequest,
  values,
  onChange,
  prices = {},
  onPriceChange,
  onChangeProduct,
  hiddenSelections = [],
  unmappedSelections = [],
  productOptions = [],
  productSelections = {},
  onSelectProduct,
  onSaveSelection,
  onDiscardSelection,
  onRefreshXy,
  saveStatuses = {},
  onLoadAllProducts,
  productCatalogLoading = false,
  isLiveXy = false,
  layoutEvidence,
  evidenceFresh = false,
}: {
  rows: QuickMachineRow[];
  focusRequest?: {code:string;request:number}|null;
  values: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
  prices?: Record<string, number>;
  onPriceChange?: (next: Record<string, number>) => void;
  onChangeProduct?: (slotCode: string) => void;
  hiddenSelections?: Array<{ slot_code: string; reason?: string }>;
  unmappedSelections?: string[];
  productOptions?: Array<{
    id: string; name: string; imageUrl?: string | null;
    sku?: string | null; barcode?: string | null; brand?: string | null; currentSellingPriceLyd?: number | null;
  }>;
  productSelections?: Record<string, string>;
  onSelectProduct?: (slotCode: string, productId: string) => void;
  onSaveSelection?: (slotCode: string) => void;
  onDiscardSelection?: (slotCode: string) => void;
  onRefreshXy?: () => void;
  saveStatuses?: Record<string, { status: "saving" | "pending" | "verified" | "error"; message?: string; requested?: {productName?:string;finalQty?:number;priceLyd?:number} }>;
  onLoadAllProducts?: () => void;
  productCatalogLoading?: boolean;
  isLiveXy?: boolean;
  layoutEvidence?: XyLayoutEvidence;
  evidenceFresh?: boolean;
}) {
  const { locale } = useLanguage();
  const ar = locale === "ar";
  const tr = (en: string, arabic: string) => ar ? arabic : en;
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [rowInputs, setRowInputs] = useState<Record<number, string>>({});
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [activeSlot, setActiveSlot] = useState<string | null>(null);
  const [laneQuery, setLaneQuery] = useState("");
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [priceEditorSlot, setPriceEditorSlot] = useState<string | null>(null);
  const [openProductSearchSlot, setOpenProductSearchSlot] = useState<string | null>(null);
  const [productSearchTerms, setProductSearchTerms] = useState<Record<string, string>>({});
  const handledFocus = useRef<number | null>(null);
  useEffect(() => {
    if (!focusRequest || handledFocus.current === focusRequest.request) return;
    const row = rows.find(r => r.slots.some(slot => slot.slotCode === focusRequest.code));
    if (!row) return;
    handledFocus.current = focusRequest.request;
    setLaneQuery(""); setAttentionOnly(false);
    setActiveSlot(focusRequest.code); setPriceEditorSlot(null); setOpenProductSearchSlot(null);
    setExpanded(previous => ({...previous, [row.rowIndex]:true}));
    const timer = window.setTimeout(() => document.getElementById(`machine-selection-${focusRequest.code}`)?.scrollIntoView({block:"center",behavior:"smooth"}),100);
    return () => window.clearTimeout(timer);
  }, [focusRequest, rows]);

  const updateOne = (slot: QuickMachineSlot, raw: string) => {
    setError("");
    const next = { ...values };
    if (raw.trim() === "") {
      delete next[slot.slotCode];
      onChange(next);
      setFeedback(tr(`Selection ${slot.slotCode}: no stock change will be sent.`,
        `الخانة ${slot.slotCode}: لن يُرسل أي تغيير للكمية.`));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > slot.capacity) {
      setError(tr(
        `Selection ${slot.slotCode} accepts 0–${slot.capacity} units.`,
        `الخانة ${slot.slotCode} تقبل من 0 إلى ${slot.capacity} وحدات.`,
      ));
      return;
    }
    next[slot.slotCode] = parsed;
    onChange(next);
    setFeedback(tr(
      `Selection ${slot.slotCode}: final stock ${parsed} staged for Complete Stop.`,
      `الخانة ${slot.slotCode}: تم تحديد الكمية النهائية ${parsed} لحفظها عند إنهاء الموقع.`,
    ));
  };

  const setWholeRow = (row: QuickMachineRow) => {
    const raw = rowInputs[row.rowIndex]?.trim() ?? "";
    const parsed = Number(raw);
    if (!raw || !Number.isSafeInteger(parsed) || parsed < 0) {
      setError(tr("Enter a whole number of units for the row.", "أدخل عدد وحدات صحيحاً للصف."));
      return;
    }
    if (row.slots.some(slot => saveStatuses[slot.slotCode]?.status === "saving")) {
      setError(tr("Wait for the selection save before setting this row.", "انتظر حفظ الخانة قبل ضبط الصف."));
      return;
    }
    const applicable = row.slots.filter((slot) => hasXyAssignedProduct(slot.vmsProductId) && slot.capacity > 0 && slot.sourceState !== "unverified");
    const tooSmall = applicable.filter((slot) => parsed > slot.capacity);
    if (tooSmall.length) {
      setError(tr(
        `Row ${row.rowIndex}: ${tooSmall.map((s) => s.slotCode).join(", ")} cannot hold ${parsed}. Use a lower row value or set those selections individually.`,
        `الصف ${row.rowIndex}: الخانات ${tooSmall.map((s) => s.slotCode).join("، ")} لا تستوعب ${parsed}. اختر عدداً أقل أو عدّلها منفردة.`,
      ));
      return;
    }
    const next = { ...values };
    applicable.forEach((slot) => { next[slot.slotCode] = parsed; });
    onChange(next);
    setError("");
    setFeedback(tr(`Row ${row.rowIndex}: ${applicable.length} selections set to ${parsed}. Press Save Selection for each edited lane, or Complete Stop to save all.`,
      `تم ضبط الصف ${row.rowIndex}: ${applicable.length} خانة على ${parsed}. احفظ كل خانة أو اضغط إنهاء الموقع لحفظ الكل.`));
  };

  const updatePrice = (slot: QuickMachineSlot, raw: string) => {
    if (!onPriceChange) return;
    const next = { ...prices };
    if (!raw.trim()) {
      delete next[slot.slotCode];
      onPriceChange(next);
      setFeedback(tr(`Selection ${slot.slotCode}: price change cleared.`,
        `الخانة ${slot.slotCode}: تم إلغاء تعديل السعر.`));
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > 1000 || Math.abs(value * 100 - Math.round(value * 100)) > 0.0001) {
      setError(tr("Price must be positive with up to two decimal places.", "السعر يجب أن يكون موجباً وبحد أقصى خانتين عشريتين."));
      return;
    }
    if (value === slot.priceLyd && (!productSelections[slot.slotCode] || productSelections[slot.slotCode] === slot.productId)) delete next[slot.slotCode];
    else next[slot.slotCode] = value;
    onPriceChange(next);
    setError("");
    setFeedback(tr(`Selection ${slot.slotCode}: price ${value.toFixed(2)} LYD staged until Complete Stop.`,
      `سعر الخانة ${slot.slotCode} = ${value.toFixed(2)} د.ل محفوظ مؤقتاً إلى حين إنهاء الموقع.`));
  };

  const displayRows = machineSelectionVisibility(rows, layoutEvidence?.review ?? [], hiddenSelections.map(row => row.slot_code));
  const actualReplacementCodes = new Set(Object.keys(productSelections).filter(code => { const slot = rows.flatMap(row => row.slots).find(s => s.slotCode === code); return !slot || productSelections[code] !== slot.productId; }));
  const editedCodes = new Set([...Object.keys(values), ...Object.keys(prices), ...actualReplacementCodes]);
  const changedCount = editedCodes.size;
  const errorCodes = Object.keys(saveStatuses).filter(code => saveStatuses[code].status === "error");
  const pendingCodes = Object.keys(saveStatuses).filter(code => saveStatuses[code].status === "pending");
  const focusLane = (code: string) => {
    setActiveSlot(code); setPriceEditorSlot(null); setOpenProductSearchSlot(null); setError("");
    const row = rows.find(r => r.slots.some(slot => slot.slotCode === code));
    if (row) setExpanded(previous => ({...previous, [row.rowIndex]: true}));
  };
  const searchTerm = laneQuery.trim().toLocaleLowerCase();
  const laneMatches = (slot: QuickMachineSlot) => {
    const replacement = productOptions.find(product => product.id === productSelections[slot.slotCode]);
    const requested = saveStatuses[slot.slotCode]?.requested?.productName;
    return (!attentionOnly || editedCodes.has(slot.slotCode) || errorCodes.includes(slot.slotCode) || pendingCodes.includes(slot.slotCode)) && (!searchTerm || [slot.slotCode,selectionDisplayCode(slot.slotCode),String(Number(slot.slotCode)),slot.productName,replacement?.name,requested].some(value => String(value ?? "").toLocaleLowerCase().includes(searchTerm)));
  };
  const filteredCount = displayRows.flatMap(row=>row.slots).filter(slot => hasXyAssignedProduct(slot.vmsProductId) && slot.capacity > 0 && slot.sourceState !== "unverified" && laneMatches(slot)).length;
  const filtering = Boolean(searchTerm || attentionOnly);
  return (
    <section id="machine-selections" className="min-w-0 scroll-mt-24 rounded-2xl border border-emerald-200 bg-white p-3 shadow-sm sm:p-5" aria-label={tr("Machine lane inventory", "مخزون خانات الجهاز")}>
      <div className="mb-3">
        <h2 className="text-lg font-bold text-slate-950">{tr("Machine selections", "خانات الجهاز")}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">{tr(
          "Enter the FINAL quantity physically inside each selection. Set a whole row with one number, then change any selection individually. These numbers are for XY only, not the number taken from storage.",
          "سجّل العدد النهائي الموجود فعلياً داخل كل خانة. يمكنك ضبط صف كامل برقم واحد ثم تعديل أي خانة وحدها. هذه أرقام XY ولا تمثل الكمية المسحوبة من المخزن.",
        )}</p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-slate-600"><span>{changedCount} {tr("unsaved","غير محفوظة")}</span><span>{pendingCodes.length} {tr("sync pending","بانتظار المزامنة")}</span>{errorCodes.length ? <span className="text-rose-700">{errorCodes.length} {tr("need attention","تحتاج مراجعة")}</span> : null}</div>
        <div className="mt-3 flex flex-wrap gap-2"><input type="search" value={laneQuery} onChange={event=>setLaneQuery(event.target.value)} placeholder={tr("Find lane number or product","ابحث برقم الخانة أو المنتج")} aria-label={tr("Find machine selection","ابحث عن خانة")} className="min-h-12 min-w-0 flex-1 rounded-lg border border-slate-300 px-3 text-base"/><button type="button" aria-pressed={attentionOnly} onClick={()=>setAttentionOnly(previous=>!previous)} className={`min-h-12 rounded-lg border px-3 text-sm font-semibold ${attentionOnly?"border-emerald-700 bg-emerald-50 text-emerald-900":"border-slate-300 text-slate-700"}`}>{tr("Edited / pending","المعدلة والمعلقة")}</button></div>
        {filtering ? <p aria-live="polite" className="mt-2 text-xs text-slate-600">{filteredCount} {tr("matching lanes","خانة مطابقة")} <button type="button" className="ms-2 min-h-8 font-semibold text-emerald-800 underline" onClick={()=>{setLaneQuery("");setAttentionOnly(false);}}>{tr("Clear filters","مسح الفلاتر")}</button></p> : null}
        {errorCodes.length ? <div className="mt-3 flex flex-wrap gap-2">{errorCodes.map(code => <button key={code} type="button" onClick={() => { setLaneQuery(""); setAttentionOnly(false); focusLane(code); requestAnimationFrame(() => document.getElementById(`machine-selection-${code}`)?.scrollIntoView({block:"center",behavior:"smooth"})); }} className="min-h-11 rounded-lg border border-rose-300 px-3 text-sm font-semibold text-rose-800">{tr("Fix lane","راجع الخانة")} {selectionDisplayCode(code)}</button>)}</div> : null}
      </div>

      {feedback ? <p role="status" aria-live="polite" className="mb-2 text-xs text-slate-600">✓ {feedback}</p> : null}
      <div className="space-y-2">
        {displayRows.map((row) => {
          const usable = row.slots.filter((s) => hasXyAssignedProduct(s.vmsProductId) && s.capacity > 0 && s.sourceState !== "unverified");
          const visibleUsable = filtering ? usable.filter(laneMatches) : usable;
          const unusable = row.slots.filter(slot => !usable.includes(slot));
          const reviewCards = [...row.reviews, ...unusable.map(slot => ({slotCode: selectionDisplayCode(slot.slotCode), state: "unassigned" as const, currentQty: null, capacity: null, previouslyConfigured: false, lastShipmentDate: null}))];
          if (filtering && !visibleUsable.length) return null;
          if (!usable.length && !reviewCards.length && !row.unreportedCodes.length) return (
            <div key={row.rowIndex} className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
              <div className="font-bold text-slate-800">{tr(`Row ${row.rowIndex}`, `الصف ${row.rowIndex}`)}</div>
              <p className="mt-1 text-xs leading-5 text-slate-600">{tr(
                "XY has no configured selections for this physical row. This does not mean the shelf is empty.",
                "لا توجد خانات مُعرّفة في XY لهذا الصف الفعلي، وهذا لا يعني أن الرف فارغ.",
              )}</p>
            </div>
          );
          const visibleCodes = [...new Set([...visibleUsable.map(s => selectionDisplayCode(s.slotCode)), ...(filtering ? [] : reviewCards).map(s => s.slotCode)])].sort((a,b) => Number(a)-Number(b));
          const rowName = visibleCodes.length ? `${visibleCodes[0]}–${visibleCodes[visibleCodes.length - 1]}` : "";
          const setCount = usable.filter((s) => Object.hasOwn(values, s.slotCode)).length;
          const open = filtering || (expanded[row.rowIndex] ?? row.slots.some(slot => editedCodes.has(slot.slotCode) || errorCodes.includes(slot.slotCode)));
          return (
            <div key={row.rowIndex} className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
              <div className="flex flex-wrap items-center gap-2 p-3">
                <button type="button" onClick={() => setExpanded((prev) => ({ ...prev, [row.rowIndex]: !open }))} disabled={filtering}
                  className="min-h-11 min-w-0 flex-1 text-start" aria-expanded={open}>
                  <div className="font-bold text-slate-950">{tr(`Row ${row.rowIndex}`, `الصف ${row.rowIndex}`)} <bdi dir="ltr" className="font-mono text-sm text-slate-500">{rowName}</bdi></div>
                  <div className="text-xs text-slate-500">{filtering ? tr(`${visibleUsable.length} matching lanes`, `${visibleUsable.length} خانة مطابقة`) : tr(`${setCount}/${usable.length} selected · Tap to edit lanes`, `تم ضبط ${setCount} من ${usable.length} · اضغط لتعديل الخانات`)}</div>
                  <div dir="ltr" className="mt-2 flex flex-wrap gap-1.5">{visibleCodes.map(code => <bdi key={code} className={`rounded px-1.5 py-0.5 text-xs font-bold ${reviewCards.some(item => item.slotCode === code) ? "bg-slate-200 text-slate-600" : "bg-slate-900 text-white"}`}>{code}</bdi>)}</div>
                  {row.unreportedCodes.length ? <div className="mt-2 text-xs text-amber-900">{tr("Numbers not returned by XY (physical presence unverified)", "أرقام لم ترجع من XY (وجودها الفعلي غير مؤكد)")}: <bdi dir="ltr">{row.unreportedCodes.join(", ")}</bdi></div> : null}
                  <div className="mt-2 flex max-w-full gap-1.5 overflow-x-auto pb-1" dir="ltr" aria-hidden="true">
                    {visibleUsable.map((slot) => {
                      const pendingId = actualReplacementCodes.has(slot.slotCode) ? productSelections[slot.slotCode] : undefined;
                      const pendingProduct = pendingId ? productOptions.find((item) => item.id === pendingId) : null;
                      const visibleName = pendingId ? pendingProduct?.name ?? slot.productName : slot.productName;
                      const visibleImage = pendingId ? pendingProduct?.imageUrl ?? null : slot.imageUrl;
                      return (
                        <span key={slot.slotCode} title={`${slot.slotCode} · ${visibleName}`}
                          className={`relative shrink-0 rounded-md border bg-white p-0.5 ${pendingId ? "border-emerald-500" : "border-slate-200"}`}>
                          <ProductThumbnail imageUrl={visibleImage} name={visibleName} size="sm" />
                          <span className="absolute -bottom-1 -right-0.5 rounded bg-slate-900 px-0.5 text-[9px] font-semibold text-white">
                            {slot.slotCode}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </button>
                {!filtering ? <><input type="number" inputMode="numeric" min={0} step={1} placeholder={tr("Qty", "العدد")}
                  value={rowInputs[row.rowIndex] ?? ""}
                  onChange={(e) => setRowInputs((prev) => ({ ...prev, [row.rowIndex]: e.target.value }))}
                  aria-label={tr(`Row ${row.rowIndex} final quantity`, `الكمية النهائية للصف ${row.rowIndex}`)}
                  className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-3 text-center text-base font-semibold text-slate-900 sm:w-20" />
                <button type="button" disabled={!usable.length} onClick={() => setWholeRow(row)}
                  className="min-h-11 rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white">
                  {tr("Set row", "ضبط الصف")}
                </button></> : null}
              </div>
              {open ? (
                <div className="grid min-w-0 grid-cols-1 items-start gap-2 border-t border-slate-200 bg-white p-2 sm:grid-cols-2 xl:grid-cols-4">
                  {[...visibleUsable.map(slot => ({kind: "editable" as const, slot, code: selectionDisplayCode(slot.slotCode)})), ...(filtering ? [] : reviewCards).map(review => ({kind: "review" as const, review, code: review.slotCode}))].sort((a,b) => Number(a.code) - Number(b.code)).map(entry => {
                    if (entry.kind === "review") {
                      const review = entry.review;
                      return <div key={entry.code} className={`min-w-0 self-start rounded-lg border p-2 ${review.state === "unassigned" ? "border-slate-200 bg-slate-50" : "border-amber-200 bg-amber-50"}`}>
                        <bdi dir="ltr" className="inline-block rounded bg-slate-600 px-2 py-1 text-sm font-bold text-white">{entry.code}</bdi>
                        <p className="mt-1 text-xs font-medium text-slate-700">{review.state === "missing_from_read" ? tr("Missing from XY read", "لم تظهر في قراءة XY") : review.state === "hidden_configured_conflict" ? tr("Previously hidden; configuration conflict", "خانة مخفية سابقاً وتحتاج مراجعة") : tr("No verified product", "بدون منتج مؤكد")}</p>
                        {review.state !== "unassigned" ? <p className="mt-1 text-xs leading-5 text-amber-900">{evidenceFresh ? tr("Check the physical lane and its configuration on the machine, then refresh XY. No stock or price can be assumed.", "راجع الخانة الفعلية وإعداداتها على الماكينة ثم حدّث XY. لا يمكن افتراض الكمية أو السعر.") : tr("Last available evidence; refresh XY to verify.", "آخر بيانات متاحة؛ حدّث XY للتحقق.")}</p> : <p className="mt-1 text-xs text-slate-500">{tr("No quantity or price edit", "لا تعديل للكمية أو السعر")}</p>}
                        {review.lastShipmentDate ? <p className="mt-1 text-xs text-amber-900">{tr("Last known sale", "آخر بيع مسجل")}: <bdi>{review.lastShipmentDate}</bdi></p> : null}
                      </div>;
                    }
                    const slot = entry.slot;
                    const changed = Object.hasOwn(values, slot.slotCode) || Object.hasOwn(prices, slot.slotCode)
                      || actualReplacementCodes.has(slot.slotCode);
                    const actionStatus = saveStatuses[slot.slotCode];
                    const selectedProductId = productSelections[slot.slotCode] ?? slot.productId ?? "";
                    const selectedProduct = productOptions.find((p) => p.id === selectedProductId);
                    const selectedName = selectedProduct?.name ?? slot.productName;
                    const replacementSelected = actualReplacementCodes.has(slot.slotCode);
                    const catalogPrice = Number(selectedProduct?.currentSellingPriceLyd ?? 0);
                    const priceDiffers = Object.hasOwn(prices, slot.slotCode) && !replacementSelected && catalogPrice > 0 && slot.priceLyd != null && Math.abs(catalogPrice - slot.priceLyd) > 0.001;
                    const selectedImageUrl = replacementSelected
                      ? selectedProduct?.imageUrl ?? null
                      : slot.imageUrl ?? selectedProduct?.imageUrl ?? null;
                    const searchQuery = (productSearchTerms[slot.slotCode] ?? "").trim().toLocaleLowerCase();
                    const searchMatches = productOptions.filter((p) =>
                      !searchQuery || [p.name, p.sku, p.barcode, p.brand].some((part) =>
                        String(part ?? "").toLocaleLowerCase().includes(searchQuery),
                      ),
                    ).slice(0, 10);
                    const isSearching = openProductSearchSlot === slot.slotCode;
                    const isActive = activeSlot === slot.slotCode;
                    const saving = actionStatus?.status === "saving";
                    const qtyKnown = slot.liveStockKnown !== false || slot.sourceState === "last_imported";
                    const laneLive = (isLiveXy || evidenceFresh) && slot.sourceState !== "last_imported" && slot.sourceState !== "unverified" && slot.liveStockKnown !== false;
                    const draftQty = values[slot.slotCode];
                    const shownQty = draftQty ?? (qtyKnown ? units(slot.currentQty) : null);
                    return (
                      <div id={`machine-selection-${slot.slotCode}`} key={slot.slotCode} className={`min-w-0 scroll-mt-24 rounded-lg border p-3 ${changed ? "border-emerald-400 bg-emerald-50" : "border-slate-200 bg-white"}`}>
                        <button type="button" aria-expanded={isActive} onClick={() => { if (isActive) {setActiveSlot(null); setOpenProductSearchSlot(null);} else focusLane(slot.slotCode); }} className="flex min-h-14 w-full items-center gap-3 text-start">
                          <ProductThumbnail imageUrl={selectedImageUrl} name={selectedName} size="md" />
                          <div className="min-w-0 flex-1">
                            <bdi dir="ltr" className="inline-block whitespace-nowrap rounded bg-slate-900 px-2 py-1 font-mono text-sm font-black text-white">{selectionDisplayCode(slot.slotCode)}</bdi>
                            <span title={selectedName} className="mt-1 block break-words text-sm font-semibold leading-5 text-slate-900">{selectedName}</span>
                            {replacementSelected ? (
                              <span className="mt-1 inline-flex rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                                {tr("Pending product", "منتج قيد الحفظ")}
                              </span>
                            ) : null}
                          </div>
                          <div className="shrink-0 text-end"><div className="text-lg font-bold tabular-nums text-slate-900">{shownQty ?? "—"}<span className="text-xs font-medium text-slate-500">/{slot.capacity}</span></div><div className="text-xs text-slate-600">{(prices[slot.slotCode] ?? slot.priceLyd)?.toFixed(2) ?? "—"} LYD</div><div className="mt-1 text-xs font-semibold text-emerald-800">{isActive ? tr("Close","إغلاق") : tr("Edit","تعديل")}</div></div>
                        </button>
                        {!isActive ? <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">{changed ? <span className="font-semibold text-amber-800">{tr("Unsaved edit","تعديل غير محفوظ")}</span> : null}{!laneLive ? <span>{tr("Last verified data","آخر بيانات مؤكدة")}</span> : null}{actionStatus?.status === "error" ? <span className="font-semibold text-rose-700">{tr("Needs attention","تحتاج مراجعة")}</span> : actionStatus?.status === "pending" ? <span>{tr("Saved · XY pending","محفوظ · بانتظار XY")}</span> : actionStatus?.status === "verified" ? <span className="text-emerald-800">{tr("XY verified","تم التحقق")}</span> : saving ? <span>{tr("Saving…","جارٍ الحفظ…")}</span> : null}</div> : null}
                        {actionStatus?.status === "pending" && actionStatus.requested ? <div className="mt-2 rounded-md bg-slate-50 p-2 text-xs text-slate-700"><span className="font-semibold">{tr("Saved request (not yet verified)","طلب محفوظ (لم يؤكد بعد)")}: </span>{[actionStatus.requested.productName,actionStatus.requested.finalQty !== undefined ? `${tr("Qty","العدد")} ${actionStatus.requested.finalQty}` : null,actionStatus.requested.priceLyd !== undefined ? `${actionStatus.requested.priceLyd.toFixed(2)} LYD` : null].filter(Boolean).join(" · ")}</div> : null}
                        {isActive ? <div className="mt-3 space-y-3 border-t border-slate-200 pt-3">
                        <span className="mt-1 block text-xs font-semibold text-slate-600">
                          {slot.sourceState === "last_imported"
                            ? tr("Last verified XY stock · not live", "آخر مخزون XY مؤكد · ليس مباشراً")
                            : slot.sourceState === "unverified"
                              ? tr("XY product not verified", "منتج XY غير مؤكد")
                              : laneLive
                                ? tr("Current in XY", "الموجود حالياً في XY")
                                : tr("Last imported stock (not live)", "آخر كمية مستوردة (ليست مباشرة)")}: <strong className="text-slate-950">{slot.liveStockKnown === false && slot.sourceState !== "last_imported"
                            ? "—" : units(slot.currentQty)}</strong>
                          {" · "}{tr("Capacity", "السعة")}: {slot.capacity}
                        </span>
                        {!slot.productId ? <p className="mt-2 text-xs font-semibold text-amber-900">{tr("XY product is not linked to Snacky yet. Verify the product identity.", "منتج XY غير مربوط بسناكي بعد. تحقق من الصنف.")}</p> : null}
                        {onSelectProduct ? (
                          <div className="mt-2">
                            <span className="block text-xs font-semibold text-slate-700">{tr("Product", "المنتج")}</span>
                            <button
                              type="button"
                              disabled={actionStatus?.status === "saving"}
                              aria-expanded={isSearching}
                              aria-label={tr(`Search replacement product for selection ${slot.slotCode}`, `البحث عن منتج بديل للخانة ${slot.slotCode}`)}
                              onClick={() => {
                                setOpenProductSearchSlot(isSearching ? null : slot.slotCode);
                                if (!isSearching && onLoadAllProducts && !productCatalogLoading) onLoadAllProducts();
                              }}
                              className="mt-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-2 py-2 text-left text-xs font-semibold text-slate-950"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <ProductThumbnail imageUrl={selectedImageUrl} name={selectedName} size="sm" />
                                <span className="min-w-0 break-words">{selectedName || tr("No product", "بدون منتج")}</span>
                              </span>
                              <span className="shrink-0 text-emerald-700">{tr("Change", "تغيير")}</span>
                            </button>
                            {isSearching ? (
                              <div className="mt-2 space-y-2 rounded-lg border border-emerald-200 bg-white p-2">
                                <input
                                  type="search"
                                  autoFocus
                                  value={productSearchTerms[slot.slotCode] ?? ""}
                                  onChange={(event) => setProductSearchTerms((previous) => ({
                                    ...previous, [slot.slotCode]: event.target.value,
                                  }))}
                                  placeholder={tr("Find product by name, SKU or barcode", "ابحث بالاسم أو الرمز أو الباركود")}
                                  aria-label={tr(`Search products for ${slot.slotCode}`, `بحث المنتجات للخانة ${slot.slotCode}`)}
                                  className="min-h-11 w-full rounded-md border border-slate-300 px-2 py-2 text-sm text-slate-950 outline-emerald-600"
                                />
                                {productCatalogLoading ? (
                                  <p role="status" className="text-xs text-slate-600">{tr("Loading all products…", "جارٍ تحميل كل المنتجات…")}</p>
                                ) : null}
                                <div role="listbox" className="max-h-48 space-y-1 overflow-y-auto">
                                  {searchMatches.map((product) => (
                                    <button
                                      key={product.id}
                                      type="button"
                                      role="option"
                                      aria-selected={product.id === selectedProductId}
                                      onClick={() => {
                                        onSelectProduct(slot.slotCode, product.id);
                                        setOpenProductSearchSlot(null);
                                        setProductSearchTerms((previous) => ({
                                          ...previous, [slot.slotCode]: "",
                                        }));
                                      }}
                                      className={`min-h-11 w-full rounded-md px-2 py-2 text-left text-sm ${product.id === selectedProductId
                                        ? "bg-emerald-100 font-bold text-emerald-950"
                                        : "text-slate-900 hover:bg-slate-100"}`}
                                    >
                                      <span className="flex items-center gap-2">
                                        <ProductThumbnail imageUrl={product.imageUrl} name={product.name} size="sm" />
                                        <span className="min-w-0">
                                          <span className="block break-words">{product.name}</span>
                                          {product.sku || product.barcode ? (
                                            <span className="block text-xs text-slate-500">{[product.sku, product.barcode].filter(Boolean).join(" · ")}</span>
                                          ) : null}
                                        </span>
                                      </span>
                                    </button>
                                  ))}
                                  {!searchMatches.length ? (
                                    <p className="px-2 py-3 text-xs text-slate-600">{tr("No matching product. Check the spelling or full catalog.", "لم نجد منتجاً مطابقاً. تحقق من الاسم أو قائمة المنتجات.")}</p>
                                  ) : null}
                                </div>
                                {onChangeProduct ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenProductSearchSlot(null);
                                      onChangeProduct(slot.slotCode);
                                    }}
                                    className="w-full rounded-md bg-slate-50 px-2 py-2 text-xs font-semibold text-emerald-800"
                                  >
                                    {tr("Open detailed product change", "فتح تغيير المنتج بالتفصيل")}
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                        <label className="mt-2 block text-sm font-semibold text-slate-700">{tr("Final quantity in lane","الكمية النهائية بالخانة")}</label>
                        <div className="flex items-center gap-2"><button type="button" aria-label={tr("Decrease final quantity","إنقاص الكمية")} disabled={saving || shownQty === null || shownQty <= 0} onClick={()=>updateOne(slot,String(Math.max(0,(shownQty ?? 0)-1)))} className="size-12 shrink-0 rounded-lg border border-slate-300 text-xl font-bold disabled:opacity-40">−</button>
                        <input type="number" inputMode="numeric" min={0} max={slot.capacity} step={1}
                          disabled={actionStatus?.status === "saving"}
                          value={Object.hasOwn(values, slot.slotCode) ? values[slot.slotCode] : ""}
                          onChange={(e) => updateOne(slot, e.target.value)}
                          placeholder={qtyKnown ? String(slot.currentQty) : "—"}
                          aria-label={tr(`Selection ${slot.slotCode} final quantity`, `العدد النهائي للخانة ${slot.slotCode}`)}
                          className="min-h-12 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-2 text-center text-lg font-bold text-slate-950" />
                        <button type="button" aria-label={tr("Increase final quantity","زيادة الكمية")} disabled={saving || shownQty === null || shownQty >= slot.capacity} onClick={()=>updateOne(slot,String(Math.min(slot.capacity,(shownQty ?? 0)+1)))} className="size-12 shrink-0 rounded-lg border border-slate-300 text-xl font-bold disabled:opacity-40">+</button><button type="button" disabled={saving} onClick={()=>updateOne(slot,String(slot.capacity))} className="min-h-12 shrink-0 rounded-lg bg-slate-100 px-3 text-sm font-bold text-slate-800">{tr("Full","ممتلئة")}</button></div>
                        {onPriceChange ? <button type="button" onClick={()=>setPriceEditorSlot(priceEditorSlot===slot.slotCode?null:slot.slotCode)} className="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-start text-sm font-semibold text-slate-700">{tr("Edit price","تعديل السعر")} · {(prices[slot.slotCode] ?? slot.priceLyd)?.toFixed(2) ?? "—"} LYD</button> : null}
                        {onPriceChange && (priceEditorSlot === slot.slotCode || Object.hasOwn(prices,slot.slotCode)) ? (
                          <label className="mt-2 block text-xs font-semibold text-slate-700">
                            {tr("Price (LYD)", "السعر (د.ل)")}
                            {priceDiffers ? <span className="mt-1 block text-xs font-normal text-slate-500">{tr("XY price differs from catalog reference", "سعر XY يختلف عن السعر المرجعي")}: <bdi>{Number(slot.priceLyd).toFixed(2)} / {catalogPrice.toFixed(2)} LYD</bdi>. {tr("Check the location-specific price before changing it.", "تحقق من سعر الموقع قبل التعديل.")}</span> : null}
                            <input type="number" inputMode="decimal" min={0.01} max={1000} step={0.01}
                              aria-label={tr(`Selection ${slot.slotCode} price`, `سعر الخانة ${slot.slotCode}`)}
                              disabled={actionStatus?.status === "saving"}
                              value={Object.hasOwn(prices, slot.slotCode) ? prices[slot.slotCode] : ""}
                              placeholder={slot.priceLyd ? Number(slot.priceLyd).toFixed(2) : "—"}
                              onChange={(e) => updatePrice(slot, e.target.value)}
                              className="mt-1 w-full rounded-md border border-slate-300 bg-white p-2 text-center text-base text-slate-950" />
                          </label>
                        ) : null}
                        {onSaveSelection ? (
                          <button type="button" onClick={() => onSaveSelection(slot.slotCode)}
                            disabled={actionStatus?.status === "saving" || !changed}
                            className="mt-2 min-h-11 w-full rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white disabled:bg-slate-300">
                            {actionStatus?.status === "saving" ? tr("Saving…", "جارٍ الحفظ…") : tr("Save selection", "حفظ الخانة")}
                          </button>
                        ) : null}
                        {(changed || actionStatus?.status === "error") && actionStatus?.status !== "saving" && onDiscardSelection ? <button type="button" onClick={() => onDiscardSelection(slot.slotCode)} className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-700">{tr("Discard local edit","إلغاء التعديل المحلي")}</button> : null}
                        {actionStatus?.status === "error" && onRefreshXy ? <button type="button" onClick={onRefreshXy} className="mt-2 min-h-11 w-full rounded-lg border border-emerald-300 bg-white text-sm font-bold text-emerald-800">{tr("Refresh XY","تحديث XY")}</button> : null}
                        {actionStatus ? (
                          <p role="status" className={`mt-1 text-xs font-semibold ${actionStatus.status === "error" ? "text-rose-700" : "text-emerald-700"}`}>
                            {actionStatus.message ?? (actionStatus.status === "pending"
                              ? tr("Saved · XY pending", "تم الحفظ · XY معلق")
                              : actionStatus.status === "verified" ? tr("XY verified", "تم التحقق في XY") : "")}
                          </p>
                        ) : null}
                        </div> : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {filtering && filteredCount === 0 ? <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">{tr("No matching lanes. Clear filters to see the full machine.","لا توجد خانات مطابقة. امسح الفلاتر لعرض الماكينة كاملة.")}</p> : null}
      {unmappedSelections.length ? (
        <div role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          {tr(
            `${unmappedSelections.length} XY selections have no confirmed physical row (codes: ${unmappedSelections.join(", ")}). No extra row was invented; ask management to verify the layout.`,
            `${unmappedSelections.length} خانة في XY ليس لها صف فعلي مؤكد (الأرقام: ${unmappedSelections.join("، ")}). لم نضف صفاً وهمياً؛ يرجى مراجعة الإدارة.`,
          )}
        </div>
      ) : null}
      {hiddenSelections.length ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          {tr(`${hiddenSelections.length} selections are hidden by management. Ask an owner or supervisor to review missing lanes.`,
            `${hiddenSelections.length} خانات مخفية بواسطة الإدارة. تواصل مع المالك أو المشرف لمراجعة الخانات الناقصة.`)}
        </div>
      ) : null}
      {error ? <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p> : null}
      <p className="mt-3 text-xs text-slate-500">{tr(
        "Press Save Selection to queue that selection immediately; Complete Stop also saves any remaining stock/price edits. Background sync retries without holding the operator.",
        "اضغط حفظ الخانة لتسجيل التغيير فوراً؛ وإنهاء الموقع يحفظ باقي تعديلات السعر والكمية. تُجرى المزامنة في الخلفية دون تعطيل المشغل.",
      )}</p>
    </section>
  );
}
