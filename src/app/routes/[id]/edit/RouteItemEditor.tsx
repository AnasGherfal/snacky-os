"use client";

import { useMemo, useState } from "react";
import { useFormStatus } from "react-dom";
import { useLanguage } from "@/components/I18nProvider";
import { ProductThumbnail } from "@/components/ProductThumbnail";
import { saveRouteItemEdits } from "@/lib/route-item-edit-actions";

function newClientId() {
  return globalThis.crypto?.randomUUID?.() ?? `row-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function productLabel(product: { name: string; sku?: string | null; category?: string | null }, locale: "ar" | "en") {
  const category = product.category ? product.category : (locale === "ar" ? "غير مصنف" : "Uncategorized");
  const sku = product.sku ? ` · ${product.sku}` : "";
  return `${product.name} · ${category}${sku}`;
}

function normalizeSearch(value: string) {
  return value.trim().toLocaleLowerCase();
}

type RouteStopOption = {
  id: string;
  machineId: string;
  label: string;
  stopOrder: number;
  status: string;
};

type ProductOption = {
  id: string;
  name: string;
  sku?: string | null;
  category?: string | null;
  imageUrl?: string | null;
};

type RouteItemRow = {
  clientKey: string;
  routeStopItemId: string | null;
  routeStopId: string;
  productId: string;
  quantity: number;
  pickedQuantity: number;
  notes: string;
  source: string;
  createdAt: string | null;
  checkedAt: string | null;
  isChecked: boolean;
};

type PlanningLane = { machineId: string; productId: string | null; code: string; current: number | null; capacity: number | null; capturedAt: string | null };

type RouteItemEditorProps = {
  routeId: string;
  routeStatus: string;
  routeStartedAt: string | null;
  readOnly: boolean;
  stops: RouteStopOption[];
  products: ProductOption[];
  initialRows: RouteItemRow[];
  availableStock?: Record<string, number> | null;
  laneRows?: PlanningLane[] | null;
  warningMessage?: string | null;
  preparationMode?: boolean;
};

type ProductPickerProps = {
  products: ProductOption[];
  value: string;
  locale: "ar" | "en";
  onChange: (productId: string) => void;
  placeholder: string;
  disabled?: boolean;
  clearAfterSelect?: boolean;
};

function rowSortValue(row: RouteItemRow, productName: string) {
  return [row.quantity > 0 ? 0 : 1, productName.toLowerCase(), row.createdAt ?? "", row.clientKey].join("|");
}

function tr(locale: "ar" | "en", en: string, ar: string) {
  return locale === "ar" ? ar : en;
}

function serializeRows(routeId: string, items: RouteItemRow[]) {
  return JSON.stringify({
    routeId,
    items: items.map((row) => ({
      id: row.routeStopItemId,
      routeStopId: row.routeStopId,
      productId: row.productId,
      quantity: row.quantity,
      notes: row.notes,
    })),
  });
}

function ProductPicker({
  products,
  value,
  locale,
  onChange,
  placeholder,
  disabled = false,
  clearAfterSelect = false,
}: ProductPickerProps) {
  const selectedProduct = products.find((product) => product.id === value) ?? null;
  const [query, setQuery] = useState(selectedProduct ? productLabel(selectedProduct, locale) : "");
  const [open, setOpen] = useState(false);
  const normalizedQuery = normalizeSearch(query);

  const filteredProducts = useMemo(() => {
    return products
      .map((product) => {
        const name = normalizeSearch(product.name);
        const sku = normalizeSearch(product.sku ?? "");
        const category = normalizeSearch(product.category ?? "");
        const searchable = `${name} ${sku} ${category}`;
        const score = !normalizedQuery
          ? 3
          : name.startsWith(normalizedQuery)
            ? 0
            : sku.startsWith(normalizedQuery)
              ? 1
              : searchable.includes(normalizedQuery)
                ? 2
                : 99;
        return { product, score };
      })
      .filter(({ score }) => score < 99)
      .sort((left, right) => left.score - right.score || left.product.name.localeCompare(right.product.name))
      .slice(0, 12)
      .map(({ product }) => product);
  }, [normalizedQuery, products]);

  const chooseProduct = (product: ProductOption) => {
    onChange(product.id);
    setQuery(clearAfterSelect ? "" : productLabel(product, locale));
    setOpen(false);
  };

  return (
    <div
      className="relative"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOpen(false);
        if (!clearAfterSelect) setQuery(selectedProduct ? productLabel(selectedProduct, locale) : "");
      }}
    >
      <div className="relative">
        <input
          type="search"
          className="field-input w-full pe-10"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            if (selectedProduct && !clearAfterSelect) setQuery("");
            setOpen(true);
          }}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete="off"
          aria-expanded={open}
          aria-label={placeholder}
        />
        <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-slate-400" aria-hidden="true">
          ⌕
        </span>
      </div>

      {open && !disabled ? (
        <div className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          {filteredProducts.length ? (
            filteredProducts.map((product) => (
              <button
                key={product.id}
                type="button"
                className="flex w-full items-start justify-between gap-3 rounded-lg px-3 py-2.5 text-start hover:bg-emerald-50 focus:bg-emerald-50 focus:outline-none"
                onPointerDown={(event) => {
                  // Keep the search input focused until selection is committed.
                  // Mobile Safari/Chrome can fire blur before click and unmount this list.
                  event.preventDefault();
                  chooseProduct(product);
                }}
                onClick={(event) => {
                  // Keyboard activation does not always produce pointerdown.
                  if (event.detail === 0) chooseProduct(product);
                }}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-slate-900">{product.name}</span>
                  <span className="mt-0.5 block truncate text-xs text-slate-500">
                    {product.category || tr(locale, "Uncategorized", "غير مصنف")}
                  </span>
                </span>
                {product.sku ? <span className="shrink-0 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600">{product.sku}</span> : null}
              </button>
            ))
          ) : (
            <div className="px-3 py-5 text-center text-sm text-slate-500">
              {tr(locale, "No matching products", "لا توجد منتجات مطابقة")}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SaveControls({
  routeId,
  locale,
  preparationMode,
  hasChanges,
}: {
  routeId: string;
  locale: "ar" | "en";
  preparationMode: boolean;
  hasChanges: boolean;
}) {
  const { pending } = useFormStatus();

  return (
    <div className="sticky bottom-3 z-20 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-h-5 text-sm" aria-live="polite">
          {pending ? (
            <span className="font-medium text-emerald-700">
              {tr(locale, "Saving changes… Please keep this page open.", "جارٍ حفظ التعديلات… يرجى إبقاء الصفحة مفتوحة.")}
            </span>
          ) : hasChanges ? (
            <span className="font-medium text-amber-700">{tr(locale, "You have unsaved changes", "لديك تعديلات غير محفوظة")}</span>
          ) : (
            <span className="text-slate-500">{tr(locale, "No unsaved changes", "لا توجد تعديلات غير محفوظة")}</span>
          )}
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <a
            href={`/routes/${routeId}`}
            className={`btn-secondary inline-flex items-center justify-center ${pending ? "pointer-events-none opacity-50" : ""}`}
            aria-disabled={pending}
          >
            {tr(locale, "Cancel", "إلغاء")}
          </a>
          <button type="submit" className="btn-primary min-w-48 disabled:cursor-wait disabled:opacity-70" disabled={pending}>
            {pending ? (
              <span className="inline-flex items-center justify-center gap-2">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
                {tr(locale, "Saving…", "جارٍ الحفظ…")}
              </span>
            ) : preparationMode ? (
              tr(locale, "Save products and build pick list", "حفظ المنتجات وبناء قائمة التحميل")
            ) : (
              tr(locale, "Save route changes", "حفظ تعديلات الجولة")
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function RouteItemEditor({
  routeId,
  routeStatus,
  routeStartedAt,
  readOnly,
  stops,
  products,
  initialRows,
  availableStock = null,
  laneRows = null,
  warningMessage,
  preparationMode = false,
}: RouteItemEditorProps) {
  const { locale } = useLanguage();
  const [rows, setRows] = useState<RouteItemRow[]>(initialRows);
  const [focusedStopId, setFocusedStopId] = useState(stops[0]?.id ?? "");
  const [search, setSearch] = useState("");
  const [catalogScope, setCatalogScope] = useState<"machine" | "all">("machine");
  const selectedStop = stops.find(stop => stop.id === focusedStopId) ?? stops[0];

  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const groupedRows = useMemo(() => {
    const byStop = new Map<string, RouteItemRow[]>();
    rows.forEach((row) => {
      byStop.set(row.routeStopId, [...(byStop.get(row.routeStopId) ?? []), row]);
    });

    return stops.map((stop) => {
      const stopRows = (byStop.get(stop.id) ?? []).slice().sort((left, right) => {
        const leftName = productById.get(left.productId)?.name ?? "";
        const rightName = productById.get(right.productId)?.name ?? "";
        return rowSortValue(left, leftName).localeCompare(rowSortValue(right, rightName));
      });
      return { stop, rows: stopRows };
    });
  }, [productById, rows, stops]);

  const selectedLanes = (laneRows ?? []).filter(lane => lane.machineId === selectedStop?.machineId);
  const laneProducts = new Set(selectedLanes.map(lane => lane.productId).filter(Boolean));
  const selectedRows = rows.filter(row => row.routeStopId === selectedStop?.id && row.quantity > 0);
  const selectedProductIds = new Set(selectedRows.map(row => row.productId));
  const totalUnits = rows.reduce((sum, row) => sum + Math.max(0, row.quantity), 0);
  const additionalNeeded = (productId: string) => rows.filter(row => row.productId === productId).reduce((sum, row) => sum + Math.max(0, row.quantity - row.pickedQuantity), 0);
  const filteredCatalog = products.filter(product => {
    const q = normalizeSearch(search);
    return (catalogScope === "all" || q || laneProducts.has(product.id) || selectedProductIds.has(product.id))
      && (!q || normalizeSearch(`${product.name} ${product.sku ?? ""} ${product.category ?? ""}`).includes(q));
  }).sort((a,b) => Number(laneProducts.has(b.id)) - Number(laneProducts.has(a.id)) || a.name.localeCompare(b.name));
  const catalogProducts = filteredCatalog.slice(0, 150);
  const payload = useMemo(() => serializeRows(routeId, rows), [routeId, rows]);
  const initialPayload = useMemo(() => serializeRows(routeId, initialRows), [initialRows, routeId]);
  const hasChanges = payload !== initialPayload;

  const updateRow = (clientKey: string, patch: Partial<RouteItemRow>) => {
    setRows((current) => current.map((row) => (row.clientKey === clientKey ? { ...row, ...patch } : row)));
  };

  const addProductToStop = (routeStopId: string, productId: string) => {
    if (readOnly || !productId) return;
    setRows((current) => {
      const existing = current.find((row) => row.routeStopId === routeStopId && row.productId === productId);
      if (existing) {
        return current.map((row) => row.clientKey === existing.clientKey ? { ...row, quantity: Math.max(1, row.quantity) } : row);
      }
      return [
        ...current,
        {
          clientKey: newClientId(),
          routeStopItemId: null,
          routeStopId,
          productId,
          quantity: 1,
          pickedQuantity: 0,
          notes: "",
          source: "manual_admin_assignment",
          createdAt: null,
          checkedAt: null,
          isChecked: false,
        },
      ];
    });
  };

  const removeRow = (row: RouteItemRow) => {
    if (readOnly) return;
    setRows((current) =>
      row.routeStopItemId
        ? current.map((item) => item.clientKey === row.clientKey ? { ...item, quantity: 0 } : item)
        : current.filter((item) => item.clientKey !== row.clientKey),
    );
  };

  const changeQuantity = (clientKey: string, value: string | number) => {
    const nextQuantity = Math.max(0, Math.floor(Number(value ?? 0) || 0));
    updateRow(clientKey, { quantity: nextQuantity });
  };

  return (
    <form action={saveRouteItemEdits} className="space-y-5">
      <input type="hidden" name="id" value={routeId} />
      <input type="hidden" name="payload" value={payload} />

      {preparationMode ? (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950">
          <div className="font-semibold">{tr(locale, "Add exact quantities at storage", "أضف الكميات الدقيقة في المخزن")}</div>
          <p className="mt-1 leading-6">{tr(locale, "Search for each product under its machine, set the exact quantity, then save once to build the route pick list.", "ابحث عن كل منتج تحت الجهاز الخاص به، وحدد الكمية الدقيقة، ثم احفظ مرة واحدة لبناء قائمة تحميل الجولة.")}</p>
        </div>
      ) : null}
      {warningMessage ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{warningMessage}</div>
      ) : null}
      {readOnly ? (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          {tr(locale, "Route already started or completed. This screen is read only.", "بدأت الجولة أو اكتملت بالفعل. هذه الشاشة للقراءة فقط.")}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <div className="font-semibold text-slate-700">
          {stops.length} {tr(locale, "machine stops", "مواقع أجهزة")}
          <span className="mx-2 text-slate-300">·</span>
          {rows.filter((row) => row.quantity > 0).length} {tr(locale, "products", "منتجات")}
        </div>
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          {tr(locale, "Route status:", "حالة الجولة:")} <span className="text-slate-900">{routeStatus}</span>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-slate-900">{tr(locale, "Choose a machine", "اختر الجهاز")}</div>
          <span className="text-sm font-medium tabular-nums text-slate-600">{totalUnits} {tr(locale, "total units", "إجمالي الوحدات")}</span>
        </div>
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label={tr(locale, "Machine stops", "مواقع الأجهزة")}>
          {groupedRows.map(({stop, rows: stopRows}) => {
            const units = stopRows.reduce((sum, row) => sum + row.quantity, 0);
            return <button key={stop.id} type="button" aria-pressed={selectedStop?.id === stop.id} onClick={() => { setFocusedStopId(stop.id); setSearch(""); setCatalogScope("machine"); }} className={`min-w-36 shrink-0 rounded-xl border p-3 text-start ${selectedStop?.id === stop.id ? "border-emerald-600 bg-emerald-50 text-emerald-950" : "border-slate-200 bg-white text-slate-700"}`}>
              <span className="block text-xs font-semibold">{stop.stopOrder}. {stop.label}</span>
              <span className="mt-1 block text-xs tabular-nums">{units} {tr(locale, "units planned", "وحدة مخططة")}</span>
            </button>;
          })}
        </div>
      </div>
      {!readOnly && selectedStop ? <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-slate-900">{tr(locale, "Product catalog", "كتالوج المنتجات")} · {selectedStop.label}</h2>
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
            {(["machine", "all"] as const).map(scope => <button key={scope} type="button" aria-pressed={catalogScope === scope} onClick={() => setCatalogScope(scope)} className={`rounded-md px-3 py-2 text-xs font-semibold ${catalogScope === scope ? "bg-white text-emerald-800 shadow-sm" : "text-slate-600"}`}>{scope === "machine" ? tr(locale,"In machine","في الجهاز") : tr(locale,"All products","كل المنتجات")}</button>)}
          </div>
        </div>
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} className="field-input mt-3 w-full" placeholder={tr(locale,"Search any product, SKU, or category…","ابحث عن أي منتج أو رمز أو تصنيف…")} aria-label={tr(locale,"Search catalog","بحث في الكتالوج")} />
        {availableStock === null || laneRows === null ? <p className="mt-2 text-xs text-amber-800">{tr(locale,"Some stock readings are unavailable. Verify quantities manually before saving.","بعض قراءات المخزون غير متاحة. تحقق من الكميات يدويًا قبل الحفظ.")}</p> : null}
        <p className="mt-2 text-xs text-slate-500">{tr(locale,"XY readings are the latest saved readings, not a live guarantee. Warehouse availability excludes other route reservations and this draft's remaining pickup.","قراءات XY هي آخر القراءات المحفوظة وليست ضمانًا لحظيًا. المتاح من المخزن يستثني حجوزات الجولات الأخرى والكميات المتبقية لهذه الجولة.")}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {catalogProducts.map(product => {
            const lanes = selectedLanes.filter(lane => lane.productId === product.id);
            const known = lanes.length > 0 && lanes.every(lane => lane.current !== null && lane.capacity !== null);
            const current = known ? lanes.reduce((sum,lane) => sum + (lane.current ?? 0),0) : null;
            const capacity = known ? lanes.reduce((sum,lane) => sum + (lane.capacity ?? 0),0) : null;
            const matchingRows = selectedRows.filter(row => row.productId === product.id);
            const planned = matchingRows.reduce((sum,row) => sum + row.quantity,0);
            const editableRow = matchingRows.length === 1 ? matchingRows[0] : null;
            const available = availableStock === null ? null : (availableStock[product.id] ?? 0) - additionalNeeded(product.id);
            return <div key={product.id} className="rounded-xl border border-slate-200 p-3">
              <div className="flex items-start gap-2">
                <ProductThumbnail imageUrl={product.imageUrl} name={product.name} size="md"/>
                <div className="min-w-0 flex-1">
                  <div className="break-words text-sm font-semibold text-slate-900">{product.name}</div>
                  <div className="text-xs text-slate-500">{product.category ?? ""}{product.sku ? ` · ${product.sku}` : ""}</div>
                  {lanes.length ? <div className="mt-1 text-xs text-slate-600">{tr(locale,"Lanes","الخانات")}: {lanes.map(lane => lane.code).join(", ")} · {current === null ? tr(locale,"Unknown XY stock","مخزون XY غير معروف") : `${current}/${capacity}`}</div> : null}
                  <div className={`mt-1 text-xs font-medium ${available !== null && available <= 0 ? "text-amber-800" : "text-slate-600"}`}>{tr(locale,"Warehouse remaining","المتبقي في المخزن")}: {available === null ? "—" : available}</div>
                </div>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-slate-600">{planned} {tr(locale,"planned","مخطط")}</span>
                {editableRow ? <div className="flex items-center overflow-hidden rounded-lg border border-slate-300">
                  <button type="button" className="h-10 w-9 border-e border-slate-200 font-semibold" onClick={() => changeQuantity(editableRow.clientKey, editableRow.quantity - 1)} aria-label={tr(locale,"Decrease quantity","تقليل الكمية")}>−</button>
                  <input type="number" min="0" step="1" value={editableRow.quantity} onChange={event => changeQuantity(editableRow.clientKey, event.target.value)} className="h-10 w-14 border-0 bg-white p-0 text-center text-sm font-semibold tabular-nums" aria-label={`${product.name} · ${tr(locale,"Quantity","الكمية")}`}/>
                  <button type="button" className="h-10 w-9 border-s border-slate-200 font-semibold" onClick={() => changeQuantity(editableRow.clientKey, editableRow.quantity + 1)} aria-label={tr(locale,"Increase quantity","زيادة الكمية")}>+</button>
                </div> : <button type="button" disabled={planned > 0} onClick={() => addProductToStop(selectedStop.id, product.id)} className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 disabled:opacity-50">{planned > 0 ? tr(locale,"Edit in assigned items below","عدل العناصر أدناه") : tr(locale,"+ Add","＋ إضافة")}</button>}
              </div>
            </div>;
          })}
        </div>
        {!catalogProducts.length ? <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">{tr(locale,"No matching machine products. Switch to All products or search by name.","لا توجد منتجات مطابقة. اختر كل المنتجات أو ابحث بالاسم.")}</p> : null}
        {filteredCatalog.length > catalogProducts.length ? <p className="mt-2 text-xs text-slate-500">{tr(locale,"Search to narrow the catalog.","ابحث لتضييق نتائج الكتالوج.")}</p> : null}
      </section> : null}
      <div className="space-y-4">
        {groupedRows.filter(({stop}) => stop.id === selectedStop?.id).map(({ stop, rows: stopRows }) => {
          const activeProductIds = new Set(stopRows.filter((row) => row.quantity > 0).map((row) => row.productId));
          const addableProducts = products.filter((product) => !activeProductIds.has(product.id));
          const activeRows = stopRows.filter((row) => row.quantity > 0);
          const removedRows = stopRows.filter((row) => row.quantity === 0 && Boolean(row.routeStopItemId));
          const stopUnits = activeRows.reduce((sum, row) => sum + row.quantity, 0);

          return (
            <section key={stop.id} className="overflow-visible rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="grid gap-4 border-b border-slate-200 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,420px)] lg:items-center">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {tr(locale, "Stop", "الموقع")} {stop.stopOrder}
                  </div>
                  <h2 className="mt-1 text-lg font-semibold text-slate-900">{stop.label}</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    {activeRows.length} {tr(locale, "products", "منتجات")} · {stopUnits} {tr(locale, "units", "وحدة")}
                  </p>
                </div>
                {!readOnly ? (
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-800">
                      {tr(locale, "Find and add a product", "ابحث عن منتج وأضفه")}
                    </label>
                    {addableProducts.length ? (
                      <ProductPicker
                        products={addableProducts}
                        value=""
                        locale={locale}
                        onChange={(productId) => addProductToStop(stop.id, productId)}
                        placeholder={tr(locale, "Search name, SKU, or category…", "ابحث بالاسم أو الرمز أو التصنيف…")}
                        clearAfterSelect
                      />
                    ) : (
                      <div className="rounded-xl bg-slate-100 px-3 py-2.5 text-sm text-slate-500">
                        {tr(locale, "All products are already added", "تمت إضافة جميع المنتجات")}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              <div className="space-y-3 p-4">
                {activeRows.length ? (
                  activeRows.map((row) => {
                    const currentProduct = productById.get(row.productId);
                    const isNewAfterStart = Boolean(row.source === "manual_admin_assignment" && routeStartedAt && row.createdAt && new Date(row.createdAt).getTime() > new Date(routeStartedAt).getTime());
                    const stopAlreadyPicked = stop.status !== "pending";
                    const additionalPickupQty = stopAlreadyPicked ? Math.max(row.quantity - row.pickedQuantity, 0) : 0;
                    const carriedSurplusQty = stopAlreadyPicked ? Math.max(row.pickedQuantity - row.quantity, 0) : 0;
                    return (
                      <article key={row.clientKey} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                        <div className="mb-2 flex items-center gap-2"><ProductThumbnail imageUrl={currentProduct?.imageUrl} name={currentProduct?.name}/><span className="text-sm font-semibold text-slate-900">{currentProduct?.name ?? tr(locale,"Unknown product","منتج غير معروف")}</span></div>
                        <div className="grid gap-3 lg:grid-cols-[minmax(240px,1.4fr)_minmax(230px,1fr)_auto] lg:items-end">
                          <label className="block">
                            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Product", "المنتج")}</span>
                            <ProductPicker
                              products={products}
                              value={row.productId}
                              locale={locale}
                              onChange={(productId) => updateRow(row.clientKey, { productId })}
                              placeholder={tr(locale, "Search for a product…", "ابحث عن منتج…")}
                              disabled={readOnly}
                            />
                          </label>

                          <label className="block">
                            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Quantity", "الكمية")}</span>
                            <div className="grid grid-cols-[44px_minmax(72px,1fr)_44px] overflow-hidden rounded-xl border border-slate-300 bg-white">
                              <button
                                type="button"
                                className="min-h-11 border-e border-slate-200 text-xl font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                                onClick={() => changeQuantity(row.clientKey, row.quantity - 1)}
                                disabled={readOnly || row.quantity <= 0}
                                aria-label={tr(locale, "Decrease quantity", "تقليل الكمية")}
                              >
                                −
                              </button>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                className="min-h-11 w-full border-0 bg-white px-2 text-center text-base font-semibold text-slate-900 outline-none"
                                value={row.quantity}
                                onChange={(event) => changeQuantity(row.clientKey, event.target.value)}
                                disabled={readOnly}
                                aria-label={tr(locale, "Quantity", "الكمية")}
                              />
                              <button
                                type="button"
                                className="min-h-11 border-s border-slate-200 text-xl font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                                onClick={() => changeQuantity(row.clientKey, row.quantity + 1)}
                                disabled={readOnly}
                                aria-label={tr(locale, "Increase quantity", "زيادة الكمية")}
                              >
                                +
                              </button>
                            </div>
                          </label>

                          {!readOnly ? (
                            <button
                              type="button"
                              className="min-h-11 rounded-xl border border-rose-200 bg-white px-4 text-sm font-semibold text-rose-700 hover:bg-rose-50"
                              onClick={() => removeRow(row)}
                            >
                              {tr(locale, "Remove", "إزالة")}
                            </button>
                          ) : null}
                        </div>

                        {stopAlreadyPicked ? (
                          <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                              <span>{tr(locale, "Already picked:", "تم استلامه سابقًا:")} <b>{row.pickedQuantity}</b></span>
                              <span>{tr(locale, "New planned total:", "الإجمالي الجديد:")} <b>{row.quantity}</b></span>
                              {additionalPickupQty > 0 ? (
                                <span className="font-semibold text-emerald-800">
                                  {tr(locale, "Operator will pick only:", "سيستلم المشغّل فقط:")} +{additionalPickupQty}
                                </span>
                              ) : carriedSurplusQty > 0 ? (
                                <span className="font-semibold text-amber-800">
                                  {tr(locale, "Already carrying surplus:", "زيادة موجودة مع المشغّل:")} {carriedSurplusQty}
                                </span>
                              ) : (
                                <span className="font-semibold text-slate-700">{tr(locale, "No additional pickup", "لا يوجد استلام إضافي")}</span>
                              )}
                            </div>
                          </div>
                        ) : null}

                        <details className="mt-2 rounded-lg border border-slate-200 bg-white p-2" open={Boolean(row.notes)}>
                          <summary className="cursor-pointer text-xs font-medium text-slate-600">{tr(locale,"Notes and machine assignment","الملاحظات وتعيين الجهاز")}</summary>
                          <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(220px,0.55fr)]">
                          <label className="block">
                            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Notes", "الملاحظات")}</span>
                            <input
                              className="field-input"
                              value={row.notes}
                              onChange={(event) => updateRow(row.clientKey, { notes: event.target.value })}
                              disabled={readOnly}
                              placeholder={tr(locale, "Optional note", "ملاحظة اختيارية")}
                            />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Machine stop", "موقع الجهاز")}</span>
                            <select
                              className="field-input"
                              value={row.routeStopId}
                              onChange={(event) => updateRow(row.clientKey, { routeStopId: event.target.value })}
                              disabled={readOnly}
                            >
                              {stops.map((option) => (
                                <option key={option.id} value={option.id}>
                                  {option.stopOrder}. {option.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        </details>
                        <div className="mt-3 flex flex-wrap gap-2 text-xs font-medium">
                          <span className="rounded-full bg-slate-200 px-2.5 py-1 text-slate-700">
                            {row.source === "manual_admin_assignment" ? tr(locale, "Manual assignment", "تعيين يدوي") : tr(locale, "Refill recommendation", "توصية تعبئة")}
                          </span>
                          {isNewAfterStart ? (
                            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-800">{tr(locale, "New added item", "عنصر مضاف جديدًا")}</span>
                          ) : null}
                          {row.isChecked ? (
                            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-700">{tr(locale, "Picked before start", "تم تحميله قبل البدء")}</span>
                          ) : null}
                          {currentProduct?.category ? (
                            <span className="rounded-full bg-white px-2.5 py-1 text-slate-500">{currentProduct.category}</span>
                          ) : null}
                        </div>
                      </article>
                    );
                  })
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center text-sm text-slate-500">
                    {tr(locale, "No products yet. Use the search above to add the first product.", "لا توجد منتجات بعد. استخدم البحث أعلاه لإضافة أول منتج.")}
                  </div>
                )}

                {removedRows.length ? (
                  <details className="rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2">
                    <summary className="cursor-pointer text-sm font-medium text-rose-700">
                      {removedRows.length} {tr(locale, "products marked for removal", "منتجات محددة للإزالة")}
                    </summary>
                    <div className="mt-2 space-y-2">
                      {removedRows.map((row) => (
                        <div key={row.clientKey} className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 text-sm">
                          <span className="truncate text-slate-700">{productById.get(row.productId)?.name ?? tr(locale, "Unknown product", "منتج غير معروف")}</span>
                          {!readOnly ? (
                            <button type="button" className="shrink-0 font-semibold text-emerald-700" onClick={() => changeQuantity(row.clientKey, 1)}>
                              {tr(locale, "Restore", "استعادة")}
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      {!readOnly ? (
        <SaveControls routeId={routeId} locale={locale} preparationMode={preparationMode} hasChanges={hasChanges} />
      ) : (
        <div className="flex">
          <a href={`/routes/${routeId}`} className="btn-secondary inline-flex items-center justify-center">
            {tr(locale, "Back to route", "العودة إلى الجولة")}
          </a>
        </div>
      )}
    </form>
  );
}
