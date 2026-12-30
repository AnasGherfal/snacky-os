"use client";
import { VisitInspections } from "@/components/VisitInspections";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ProductThumbnail } from "@/components/ProductThumbnail";
import { QuantityStepper } from "@/components/QuantityStepper";
import { useLanguage } from "@/components/I18nProvider";
import { confirmPickupDirect } from "@/lib/direct-pickup-actions";
import { confirmSupplementalRoutePickup } from "@/lib/supplemental-route-pickup-actions";
import { startRoute } from "@/lib/operator-actions";
import { formatProductQuantity } from "@/lib/product-quantity";
import { comparePickupProductRows } from "@/lib/route-pickup-checklist";
import { reviewPickup } from "@/lib/pickup-review";
import { shelfTotals, productSearch, compareCatalogProducts, filterPickupItemsForDisplay } from "@/lib/route-pickup-checklist";
import { isFreshMorningRecommendation,matchingMorningRecommendations,manualPickupDraftNeedsReview,pickupPlanSignature,restorePickupDraft,type MorningRecommendation,type PickupDraft } from "@/lib/morning-pickup-refresh";

const LEGACY_PICKUP_CHECKLIST_STORAGE_PREFIX = "snacky:route-pickup-checklist";
const PICKUP_PROGRESS_STORAGE_PREFIX = "snacky:route-pick-progress";

type PickStopItem = {
  routeStopItemId: string;
  routeStopId: string | null;
  machineId: string | null;
  productId: string;
  productName: string;
  productCategory: string | null;
  sku: string | null;
  caseQuantity: number;
  requestedQty: number;
  totalPlannedQty: number;
  alreadyPickedQty: number;
  availableStorageQty: number;
  confirmedQty: number;
  isSupplemental: boolean;
  reason: string;
  notes: string;
  source: string | null;
  morning?: MorningRecommendation;
};

type PickStopGroup = {
  routeStopId: string;
  machineId: string | null;
  machineName: string;
  machineCode: string;
  locationName: string;
  stopOrder: number;
  items: PickStopItem[];
};

type ProductOption = {
  barcode: string | null;
  id: string;
  sku: string | null;
  name: string;
  category: string | null;
  imageUrl: string | null;
  caseQuantity: number;
  availableStorageQty: number;
};

type ExtraPickItem = {
  id: string;
  targetStopId: string;
  productId: string;
  quantity: number;
  reason: string;
  notes: string;
};

type ApiRow = Record<string, unknown>;
type MorningState={status:"idle"|"checking"|"fresh"|"partial"|"unavailable"|"locked";checkedAt:string|null;freshCount:number;reviewCount:number;changedCount:number;shortageCount:number;before:number;after:number};
const emptyMorning:MorningState={status:"idle",checkedAt:null,freshCount:0,reviewCount:0,changedCount:0,shortageCount:0,before:0,after:0};
function morningSummary(items:PickStopItem[],checkedAt:string|null):MorningState{
 const rows=items.filter(item=>item.morning).map(item=>item.morning!);
 const freshCount=rows.filter(row=>isFreshMorningRecommendation(row.reason)).length;
 return {status:rows.length&&freshCount===rows.length?"fresh":rows.length?"partial":"unavailable",checkedAt,freshCount,reviewCount:rows.length-freshCount,changedCount:rows.filter(row=>row.pickupQty!==row.plannedQty).length,shortageCount:rows.filter(row=>row.warehouseLimited).length,before:rows.reduce((n,row)=>n+row.plannedQty,0),after:rows.reduce((n,row)=>n+row.pickupQty,0)};
}

function asRows(value: unknown): ApiRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is ApiRow => Boolean(row) && typeof row === "object" && !Array.isArray(row));
}

function optionalText(value: unknown) {
  if (typeof value === "string") return value.trim() || null;
  if (value === null || value === undefined) return null;
  const next = String(value).trim();
  return next || null;
}

function textOrFallback(value: unknown, fallback: string) {
  return optionalText(value) ?? fallback;
}

function unitQuantity(value: unknown) {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function normalizedCaseQuantity(value: unknown) {
  const parsed = Number(value ?? 1);
  if (!Number.isFinite(parsed)) return 1;
  return Math.max(1, Math.floor(parsed));
}

export default function PickListPage() {
  const router = useRouter();
  const params = useParams<{ id?: string | string[] }>();
  const searchParams = useSearchParams();
  const { locale } = useLanguage();
  const isArabic = locale === "ar";
  const quantityOptions = { compact: true, locale: isArabic ? "ar" : "en" } as const;
  const rawRouteId = params?.id;
  const routeId = Array.isArray(rawRouteId) ? rawRouteId[0] ?? "" : rawRouteId ?? "";
  const shouldStartRoute = searchParams.get("start") === "1";
  const requestedStopId = searchParams.get("stop")?.trim() ?? "";
  const startAttempted = useRef(false);
  const submissionIdRef = useRef(crypto.randomUUID());
  const [loadedRoute, setLoadedRoute] = useState<string | null>(null);
  const [draftKey, setDraftKey] = useState("");
  const [draftFailed, setDraftFailed] = useState(false);
  const hydratedRoute=useRef<string|null>(null);
  const loadSequence=useRef(0);
  const [pickupTouched,setPickupTouched]=useState(false);
  const [morning,setMorning]=useState<MorningState>(emptyMorning);

  const [stopGroups, setStopGroups] = useState<PickStopGroup[]>([]);
  const [selectedStopIds, setSelectedStopIds] = useState<string[]>([]);
  const [focusedStopId, setFocusedStopId] = useState<string | null>(null);
  const [stockKnown, setStockKnown] = useState(false);
  const [productOptions, setProductOptions] = useState<ProductOption[]>([]);
  const [extras, setExtras] = useState<ExtraPickItem[]>([]);
  const [checkedPickupItemIds, setCheckedPickupItemIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [remainingPickupMode, setRemainingPickupMode] = useState(false);
  const [supplementalMode, setSupplementalMode] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [smartPlanning, setSmartPlanning] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pickupSearch, setPickupSearch] = useState("");
  const [remainingOnly, setRemainingOnly] = useState(false);
  // Route-line filtering and warehouse catalog search serve different purposes:
  // a stocked product may not have been assigned to this route yet.
  const storageSearchMatches = useMemo(() => {
    const needle = pickupSearch.trim().toLocaleLowerCase();
    if (!needle || supplementalMode) return [];
    const matches = productSearch(needle);
    return productOptions
      .filter(product => matches([product.name, product.sku, product.barcode, product.category]))
      .sort((a,b) => Number(b.availableStorageQty > 0) - Number(a.availableStorageQty > 0))
      .slice(0, 12);
  }, [pickupSearch, productOptions, supplementalMode]);

  const copy = useMemo(
    () =>
      isArabic
        ? {
            title: supplementalMode ? "استلام إضافي للمسار" : remainingPickupMode ? "متابعة استلام المسار" : "استلام منتجات المسار",
            subtitle: supplementalMode
              ? "هذه فقط الكميات التي أضيفت بعد الاستلام السابق. الكميات التي أخذتها سابقًا لن تتكرر."
              : remainingPickupMode
                ? "هذه محطات المسار الأصلية التي لم يتم استلام منتجاتها بعد. الكميات المستلمة للمحطات الأخرى لن تتكرر."
                : "راجع الكميات، علّم ما تم أخذه، ثم أكّد الاستلام مرة واحدة.",
            back: "العودة للمسار",
            retry: "إعادة المحاولة",
            loading: "جارٍ تحميل قائمة الاستلام…",
            stops: "المحطات",
            selectAll: "تحديد الكل",
            clearAll: "إلغاء الكل",
            includeInPickup: "استلام هذه المحطة",
            viewItems: "عرض المنتجات",
            viewing: "معروض الآن",
            showAllItems: "عرض منتجات كل المحطات المحددة",
            partialStopWarning: "سيتم استلام المحطات المحددة فقط. المحطات غير المحددة ستبقى بانتظار الاستلام.",
            planned: supplementalMode ? "الكمية الإضافية" : "المطلوب",
            alreadyPicked: "تم استلامه سابقًا",
            newTotal: "الإجمالي الجديد",
            available: "المتوفر بالمخزن",
            pickup: supplementalMode ? "استلام إضافي" : "الاستلام",
            reason: "السبب",
            notes: "ملاحظات",
            extras: "منتجات إضافية",
            addExtra: "إضافة منتج",
            product: "المنتج",
            destination: "المحطة / الماكينة",
            chooseDestination: "اختر المحطة التي سيذهب إليها المنتج",
            quantity: "الكمية",
            remove: "حذف",
            summary: "ملخص الاستلام",
            units: "وحدة",
            confirm: supplementalMode ? "تأكيد الاستلام الإضافي" : remainingPickupMode ? "تأكيد الاستلام المتبقي" : "تأكيد الاستلام",
            confirming: supplementalMode ? "جارٍ تأكيد الإضافة…" : remainingPickupMode ? "جارٍ تأكيد الاستلام المتبقي…" : "جارٍ التأكيد…",
            picked: "تم أخذه",
            progress: "تم أخذ",
            chooseStop: "اختر محطة واحدة على الأقل.",
            chooseProduct: "اختر منتجًا لكل سطر إضافي أو احذف السطر.",
            chooseExtraDestination: "كل منتج إضافي يجب ربطه بمحطة / ماكينة حتى يُضاف فعليًا للجولة.",
            checkAll: "علّم كل منتجات الاستلام المحددة قبل تأكيد الاستلام.",
            locked: "هذا المسار مقفل ولا يمكن تعديل الاستلام.",
            alreadyConfirmed: supplementalMode ? "لا توجد كميات إضافية معلقة." : "تم تأكيد استلام هذا المسار مسبقًا.",
            noItems: supplementalMode ? "لا توجد كميات إضافية مطلوبة." : "لا توجد منتجات مطلوبة للاستلام.",
            stockWarning: "الكمية المختارة أعلى من المخزون الظاهر. سيقوم النظام بالتحقق من المخزون الفعلي مرة أخرى عند التأكيد.",
            directNote: supplementalMode
              ? "سيتم خصم الكمية الإضافية فقط من المخزن وإضافتها لحقيبتك. الاستلام السابق وحالة الجولة لن يتغيرا."
              : remainingPickupMode
                ? "سيتم خصم منتجات المحطات المتبقية المحددة فقط من المخزن. الاستلام السابق لن يتكرر."
                : "يجب وضع علامة الصح على كل منتج محدد قبل تأكيد الاستلام. المنتجات الإضافية تُحفظ فعليًا على المحطة وتظهر للإدارة في ملخص الجولة بعد التأكيد.",
            extraNote: "المنتج الإضافي ليس مجرد ملاحظة: عند التأكيد يُضاف للمحطة المختارة ويُخصم من المخزن ويظهر في ملخص الإدارة.",
            startFailed: "تعذر بدء المسار.",
            smartTitle: "استلام ذكي بالذكاء الاصطناعي",
            smartDescription: "يفحص Snacky المبيعات الفعلية، كميات XY الحالية والمخزون المتوفر، ثم يعيد توزيع المنتجات والفتحات قبل أن تبدأ الاستلام.",
            smartButton: "إنشاء الاستلام الذكي",
            smartWorking: "جارٍ تحليل المبيعات والمخزون…",
            smartNoEmpty: "قاعدة أساسية: لا تترك فتحة صالحة فارغة. يمكن تكرار نفس المنتج القوي في أكثر من فتحة إذا كان ذلك أفضل للمبيعات.",
            smartApplied: "تم تطبيق خطة الاستلام الذكية.",
          }
        : {
            title: supplementalMode ? "Additional route pickup" : remainingPickupMode ? "Continue route pickup" : "Route pickup",
            subtitle: supplementalMode
              ? "These are only the quantities added after your earlier pickup. Previously picked stock will not be duplicated."
              : remainingPickupMode
                ? "These are the original route stops still waiting for pickup. Stock already picked for other stops will not be duplicated."
                : "Review quantities, mark what you physically picked, then confirm once.",
            back: "Back to route",
            retry: "Retry",
            loading: "Loading pickup list…",
            stops: "Stops",
            selectAll: "Select all",
            clearAll: "Clear all",
            includeInPickup: "Pick this stop",
            viewItems: "View items",
            viewing: "Viewing now",
            showAllItems: "Show all selected stops",
            partialStopWarning: "Only checked stops will be picked now. Unchecked stops will stay waiting for pickup.",
            planned: supplementalMode ? "Additional required" : "Planned",
            alreadyPicked: "Already picked",
            newTotal: "New total",
            available: "Storage available",
            pickup: supplementalMode ? "Additional pickup" : "Pickup",
            reason: "Reason",
            notes: "Notes",
            extras: "Extra products",
            addExtra: "Add product",
            product: "Product",
            destination: "Stop / machine",
            chooseDestination: "Choose the stop that will receive this product",
            quantity: "Quantity",
            remove: "Remove",
            summary: "Pickup summary",
            units: "units",
            confirm: supplementalMode ? "Confirm additional pickup" : remainingPickupMode ? "Confirm remaining pickup" : "Confirm pickup",
            confirming: supplementalMode ? "Confirming additional pickup…" : remainingPickupMode ? "Confirming remaining pickup…" : "Confirming…",
            picked: "Picked",
            progress: "Picked",
            chooseStop: "Select at least one stop.",
            chooseProduct: "Choose a product for every extra row or remove the empty row.",
            chooseExtraDestination: "Every extra product must be assigned to a stop / machine so it becomes part of the route.",
            checkAll: "Check every selected pickup item before confirming pickup.",
            locked: "This route is locked and pickup cannot be edited.",
            alreadyConfirmed: supplementalMode ? "There is no additional pickup pending." : "Pickup for this route has already been confirmed.",
            noItems: supplementalMode ? "There are no additional quantities to pick up." : "There are no products to pick up.",
            stockWarning: "Selected quantity is above visible stock. The system will validate physical stock again on confirmation.",
            directNote: supplementalMode
              ? "Only the added quantity will leave storage and enter your operator bag. The earlier pickup and route state stay unchanged."
              : remainingPickupMode
                ? "Only the selected remaining stops will leave storage and enter your operator bag. Earlier pickup stays unchanged."
                : "Every selected pickup item must be checked before confirmation. Extra products are saved to the selected stop and appear in the admin route summary after confirmation.",
            extraNote: "An extra product is a real route item: confirmation assigns it to the selected stop, deducts stock, and exposes it in the admin summary.",
            startFailed: "Could not start route.",
            smartTitle: "AI Smart Pickup",
            smartDescription: "Snacky checks real sales, current XY quantities and available storage, then re-merchandises products and lanes before you pick stock.",
            smartButton: "Build Smart Pickup",
            smartWorking: "Analyzing sales and storage…",
            smartNoEmpty: "Hard rule: no usable lane is left empty. The same strong seller may be repeated across multiple lanes when that is the better sales decision.",
            smartApplied: "Smart pickup plan applied.",
          },
    [isArabic, remainingPickupMode, supplementalMode],
  );

  const selectedStopSet = useMemo(() => new Set(selectedStopIds), [selectedStopIds]);
  const selectedGroups = useMemo(
    () => stopGroups.filter((group) => selectedStopSet.has(group.routeStopId)),
    [stopGroups, selectedStopSet],
  );
  const displayedGroups = useMemo(() => {
    if (!focusedStopId) return selectedGroups;
    const focused = stopGroups.find((group) => group.routeStopId === focusedStopId);
    return focused ? [focused] : selectedGroups;
  }, [focusedStopId, selectedGroups, stopGroups]);
  const productById = useMemo(() => new Map(productOptions.map((product) => [product.id, product])), [productOptions]);
  const selectedPickupItemIds = useMemo(
    () => selectedGroups.flatMap((group) => group.items.map((item) => item.routeStopItemId)),
    [selectedGroups],
  );
  const checkedPickupItemSet = useMemo(() => new Set(checkedPickupItemIds), [checkedPickupItemIds]);
  // Filters affect the visible rows only. All pickup acknowledgement and
  // submission calculations below continue to use selectedGroups.
  const visibleGroups = useMemo(() => displayedGroups.map(group => ({
    group,
    visibleItems: filterPickupItemsForDisplay(group.items, pickupSearch, remainingOnly, checkedPickupItemSet),
  })).filter(entry => entry.visibleItems.length > 0), [displayedGroups, pickupSearch, remainingOnly, checkedPickupItemSet]);
  const sharedProducts = useMemo(() => shelfTotals(selectedGroups, checkedPickupItemSet),
    [selectedGroups, checkedPickupItemSet]);
  const visibleLineCount = visibleGroups.reduce((sum, entry) => sum + entry.visibleItems.length, 0);
  const displayedLineCount = displayedGroups.reduce((sum, group) => sum + group.items.length, 0);
  const pickedProgressCount = useMemo(
    () => selectedPickupItemIds.filter((id) => checkedPickupItemSet.has(id)).length,
    [selectedPickupItemIds, checkedPickupItemSet],
  );
  const allSelectedPickupItemsChecked = useMemo(
    () => selectedPickupItemIds.length > 0 && selectedPickupItemIds.every((id) => checkedPickupItemSet.has(id)),
    [selectedPickupItemIds, checkedPickupItemSet],
  );
  const {totalUnits, unresolved, shortages} = useMemo(
    () => reviewPickup(selectedGroups, supplementalMode ? [] : extras, productById, stockKnown),
    [selectedGroups, supplementalMode, extras, productById, stockKnown],
  );

  const loadPickList = useCallback(async () => {
    if (!routeId) {
      setError("Route id is missing.");
      setLoading(false);
      return;
    }

    const sequence=++loadSequence.current;
    hydratedRoute.current=null;
    setLoadedRoute(null);
    setMorning(emptyMorning);
    setLoading(true);
    setError("");
    try {
      if (shouldStartRoute && !startAttempted.current) {
        startAttempted.current = true;
        const startResult = await startRoute(routeId);
        if (!startResult.success) throw new Error(copy.startFailed);
        setNotice(isArabic ? "تم بدء المسار." : "Route started.");
      }

      const response = await fetch(`/api/operator/routes/${routeId}/pick-list`, { cache: "no-store" });
      const data: unknown = await response.json();
      const payload = data && typeof data === "object" && !Array.isArray(data) ? (data as ApiRow) : {};
      if (!response.ok) throw new Error(textOrFallback(payload.error, "Could not load pickup list."));

      const nextSupplementalMode = Boolean(payload.supplementalMode);
      const nextRemainingPickupMode = Boolean(payload.remainingPickupMode);
      const groups: PickStopGroup[] = asRows(payload.stopGroups)
        .map((group): PickStopGroup | null => {
          const routeStopId = optionalText(group.route_stop_id);
          if (!routeStopId) return null;
          const machineId = optionalText(group.machine_id);
          const items = asRows(group.items)
            .map((item): PickStopItem | null => {
              const routeStopItemId = optionalText(item.route_stop_item_id);
              const productId = optionalText(item.product_id);
              if (!routeStopItemId || !productId) return null;
              const totalPlannedQty = unitQuantity(item.planned_qty);
              const alreadyPickedQty = unitQuantity(item.already_picked_qty ?? item.picked_qty);
              const isSupplemental = Boolean(item.is_supplemental_pending);
              if (nextSupplementalMode && !isSupplemental) return null;
              const requestedQty = nextSupplementalMode
                ? unitQuantity(item.additional_pickup_qty)
                : totalPlannedQty;
              const availableStorageQty = nextSupplementalMode || nextRemainingPickupMode
                ? unitQuantity(item.physical_storage_available_qty)
                : unitQuantity(item.available_storage_qty);
              const hasSavedPickQty = item.picked_qty !== null && item.picked_qty !== undefined;
              return {
                routeStopItemId,
                routeStopId: optionalText(item.route_stop_id) ?? routeStopId,
                machineId: optionalText(item.machine_id) ?? machineId,
                productId,
                productName: textOrFallback(item.product_name, isArabic ? "منتج غير معروف" : "Unknown product"),
                productCategory: optionalText(item.category),
                sku: optionalText(item.sku),
                caseQuantity: Math.max(1, Number(item.case_quantity ?? 1)),
                requestedQty,
                totalPlannedQty,
                alreadyPickedQty,
                availableStorageQty,
                confirmedQty: nextSupplementalMode
                  ? Math.min(requestedQty, availableStorageQty)
                  : (hasSavedPickQty ? unitQuantity(item.picked_qty) : Math.min(requestedQty, availableStorageQty)),
                isSupplemental,
                source: optionalText(item.source),
                reason: textOrFallback(item.reason, "Product not available in storage"),
                notes: optionalText(item.notes) ?? "",
              };
            })
            .filter((item): item is PickStopItem => Boolean(item))
            .sort((a, b) => comparePickupProductRows(a, b));

          return {
            routeStopId,
            machineId,
            machineName: textOrFallback(group.machine_name, isArabic ? "ماكينة غير معروفة" : "Unknown machine"),
            machineCode: textOrFallback(group.machine_code, "-"),
            locationName: textOrFallback(group.location_name, isArabic ? "موقع غير معروف" : "Unknown location"),
            stopOrder: Number(group.stop_order ?? 0),
            items,
          };
        })
        .filter((group): group is PickStopGroup => group !== null && group.items.length > 0)
        .sort((a, b) => a.stopOrder - b.stopOrder);

      const products: ProductOption[] = asRows(payload.productOptions)
        .map((product) => ({
          id: optionalText(product.id) ?? "",
          sku: optionalText(product.sku),
          barcode: optionalText(product.barcode),
          name: textOrFallback(product.name, isArabic ? "منتج غير معروف" : "Unknown product"),
          category: optionalText(product.category),
          imageUrl: optionalText(product.imageUrl ?? product.image_url),
          caseQuantity: normalizedCaseQuantity(product.caseQuantity ?? product.case_quantity),
          availableStorageQty: unitQuantity(product.availableStorageQty ?? product.available_storage_qty),
        }))
        .filter((product) => Boolean(product.id))
        .sort(compareCatalogProducts);

      const loadedExtras: ExtraPickItem[] = asRows(payload.extraItems)
        .map((item) => ({
          id: crypto.randomUUID(),
          targetStopId: optionalText(item.routeStopId ?? item.route_stop_id) ?? "",
          productId: optionalText(item.productId ?? item.product_id) ?? "",
          quantity: unitQuantity(item.quantity),
          reason: textOrFallback(item.reason, "Customer demand"),
          notes: optionalText(item.notes) ?? "",
        }))
        .filter((item) => Boolean(item.productId) || item.quantity > 0);

      const mode=nextSupplementalMode?"supplemental":nextRemainingPickupMode?"remaining":"initial";
      const initialEligible=!payload.locked&&!payload.confirmed&&!payload.prepared&&!nextSupplementalMode&&!nextRemainingPickupMode;
      const identities=groups.flatMap(group=>group.items);
      const viewer = optionalText(payload.pickupViewerId);
      const key = viewer ? `${PICKUP_PROGRESS_STORAGE_PREFIX}:${routeId}:${viewer}` : "";
      let rawDraft:unknown=null;
      let storageUnavailable=false;
      try{
        window.localStorage.removeItem(`${LEGACY_PICKUP_CHECKLIST_STORAGE_PREFIX}:${routeId}`);
        const saved=key ? window.localStorage.getItem(key) : null;
        // Older shared-device drafts cannot prove who checked the items.
        if (!key || (!saved && window.localStorage.getItem(`${PICKUP_PROGRESS_STORAGE_PREFIX}:${routeId}`))) storageUnavailable=true;
        if(saved)rawDraft=JSON.parse(saved);
      }catch{storageUnavailable=true;}
      const restored=!payload.locked&&!payload.confirmed&&!payload.prepared?restorePickupDraft(rawDraft,identities,mode):null;
      const untouchedDraft=rawDraft!==null&&typeof rawDraft==="object"&&!Array.isArray(rawDraft)&&(rawDraft as {version?:number;touched?:boolean}).version===2&&(rawDraft as {touched?:boolean}).touched===false;
       const hadUnreliableDraft=storageUnavailable||Boolean(rawDraft&&!untouchedDraft&&(!Array.isArray(rawDraft)||rawDraft.length>0)&&!restored);
      let nextMorning:MorningState=emptyMorning;
      const recheckManualIds=new Set<string>();
      if(restored){
        const savedById=new Map(restored.lines.map(row=>[row.id,row]));
        for(const item of identities){
          const saved=savedById.get(item.routeStopItemId)!;
          item.confirmedQty=saved.quantity;item.reason=saved.reason;item.notes=saved.notes;
          if(manualPickupDraftNeedsReview(item,saved))recheckManualIds.add(item.routeStopItemId);
          // Only restore a proposal if its identity still agrees with the saved plan.
          if(saved.morning&&matchingMorningRecommendations([item],[saved.morning]))item.morning=saved.morning;
        }
        nextMorning={...morningSummary(identities,restored.morningCheckedAt),status:"locked"};
      }else if(initialEligible&&identities.length&&!loadedExtras.length&&!hadUnreliableDraft){
        setMorning({...emptyMorning,status:"checking"});
        const controller=new AbortController();
        const timeout=window.setTimeout(()=>controller.abort(),25000);
        try{
          const refresh=await fetch(`/api/operator/routes/${routeId}/morning-pickup`,{cache:"no-store",signal:controller.signal});
          const result=await refresh.json().catch(()=>null);
          if(!refresh.ok||!result?.ok)throw Error("Fresh XY data unavailable");
          if(result.eligible===true){
            const proposed=matchingMorningRecommendations(identities,result.recommendations);
            if(!proposed)throw Error("Route changed during refresh");
            for(const item of identities){
              const row=proposed.get(item.routeStopItemId)!;
              item.morning=row;
              item.availableStorageQty=row.warehouseQty;
              item.confirmedQty=row.pickupQty;
              if(row.pickupQty!==item.requestedQty){
                item.reason=row.warehouseLimited?"Product not available in storage":row.pickupQty>item.requestedQty?"Customer demand":"Other";
                const audit=row.warehouseLimited?"Morning refresh — warehouse limit":isFreshMorningRecommendation(row.reason)?"Morning refresh — direct XY":"Morning refresh — original target; manual review";
                item.notes=[item.notes,`${audit}: ${row.plannedQty} → ${row.pickupQty} (${row.readAt??result.checkedAt??"unverified"})`].filter(Boolean).join(" · ");
              }
            }
            nextMorning=morningSummary(identities,optionalText(result.checkedAt));
          }else nextMorning={...emptyMorning,status:"unavailable"};
        }catch{nextMorning={...emptyMorning,status:"unavailable"};}
        finally{window.clearTimeout(timeout);}
      }else if(initialEligible)nextMorning={...emptyMorning,status:hadUnreliableDraft?"locked":"unavailable"};
      if(sequence!==loadSequence.current)return;
      if(hadUnreliableDraft)setNotice(isArabic?"تغيرت قائمة الاستلام أو لم تُحفظ الكميات السابقة. راجع ما أخذته فعلياً وأعد تحديد المنتجات. لم يُطبّق تحديث تلقائي.":"The previous checklist quantities could not be safely restored. Recheck what you physically collected. No automatic refresh was applied.");
      if(recheckManualIds.size)setNotice(isArabic?"كانت بعض الكميات المسندة يدوياً مخفضة بتحديث سابق. راجع الكمية المعتمدة وما استلمته فعلياً ثم أعد تحديدها. لم نغيّر كميات الاستلام المسجلة.":"An older refresh reduced some manual assignments. Recheck the assigned quantity and actual pickup before checking those items again. Your entered counts have not changed.");
      setDraftKey(key);
      setLoadedRoute(routeId);
      const previousId = (restored as (PickupDraft & {submissionId?: unknown}) | null)?.submissionId;
      submissionIdRef.current = typeof previousId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(previousId)
        ? previousId : crypto.randomUUID();
      setMorning(nextMorning);
      setPickupTouched(Boolean(restored||hadUnreliableDraft));
      setCheckedPickupItemIds(restored?restored.checkedIds.filter(id=>!recheckManualIds.has(id)):[]);
      setStopGroups(groups);
      const requestedGroup = requestedStopId ? groups.find((group) => group.routeStopId === requestedStopId) : null;
      // A stop query parameter is a viewing/focus hint only. It must never
      // silently narrow the pickup scope. The operator can inspect one machine
      // while all route stops remain selected for the final pickup.
      setSelectedStopIds(groups.map((group) => group.routeStopId));
      if(restored)setSelectedStopIds(restored.selectedStopIds);
      setFocusedStopId(requestedGroup?.routeStopId ?? null);
      setStockKnown(payload.storageAvailabilityLoaded === true);
      setProductOptions(products);
      setExtras(restored?restored.extras:nextSupplementalMode || nextRemainingPickupMode ? [] : loadedExtras);
      setRemainingPickupMode(nextRemainingPickupMode);
      setSupplementalMode(nextSupplementalMode);
      setPrepared(Boolean(payload.prepared));
      setLocked(Boolean(payload.locked));
      setConfirmed(Boolean(payload.confirmed));
      hydratedRoute.current=routeId;
    } catch (cause) {
      if(sequence===loadSequence.current)setError(cause instanceof Error ? cause.message : "Could not load pickup list.");
    } finally {
      if(sequence===loadSequence.current)setLoading(false);
    }
  }, [copy.startFailed, isArabic, requestedStopId, routeId, shouldStartRoute]);

  useEffect(() => {
    void loadPickList();
  }, [loadPickList]);

  useEffect(()=>{
    if(!routeId||loading||submitting||locked||confirmed||prepared||hydratedRoute.current!==routeId)return;
    const items=stopGroups.flatMap(group=>group.items);
    const mode=supplementalMode?"supplemental":remainingPickupMode?"remaining":"initial";
    if (!draftKey) return;
    const draft: PickupDraft & {submissionId: string} = {
      submissionId: submissionIdRef.current,
      version:2,signature:pickupPlanSignature(items,mode),touched:pickupTouched,
      lines:items.map(item=>({id:item.routeStopItemId,quantity:item.confirmedQty,reason:item.reason,notes:item.notes,morning:item.morning})),
      checkedIds:checkedPickupItemIds,selectedStopIds,extras,morningCheckedAt:morning.checkedAt,
    };
    let failed = false;
    try {
      window.localStorage.setItem(draftKey, JSON.stringify(draft));
    } catch {
      failed = true;
      try { window.localStorage.removeItem(draftKey); } catch { /* Browser storage unavailable. */ }
    }
    // Write immediately for reload recovery. Only defer the result notification.
    let active = true;
    queueMicrotask(() => { if (active) setDraftFailed(failed); });
    return () => { active = false; };
  },[routeId,draftKey,loading,submitting,locked,confirmed,prepared,stopGroups,remainingPickupMode,supplementalMode,pickupTouched,checkedPickupItemIds,selectedStopIds,extras,morning.checkedAt]);

  function updateItem(routeStopItemId: string, patch: Partial<PickStopItem>) {
    setPickupTouched(true);
    if(Object.hasOwn(patch,"confirmedQty"))setCheckedPickupItemIds(current=>current.filter(id=>id!==routeStopItemId));
    setStopGroups((current) =>
      current.map((group) => ({
        ...group,
        items: group.items.map((item) => (item.routeStopItemId === routeStopItemId ? { ...item, ...patch } : item)),
      })),
    );
  }

  function updateExtra(id: string, patch: Partial<ExtraPickItem>) {
    setPickupTouched(true);
    setExtras((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function toggleStop(stopId: string, checked: boolean) {
    setPickupTouched(true);
    setSelectedStopIds((current) =>
      checked ? Array.from(new Set([...current, stopId])) : current.filter((id) => id !== stopId),
    );
  }

  function togglePickedProgress(itemId: string) {
    setPickupTouched(true);
    setCheckedPickupItemIds((current) =>
      current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId],
    );
  }

  function addExtraRow() {
    setPickupTouched(true);
    const defaultStopId = selectedStopIds[0] ?? stopGroups[0]?.routeStopId ?? "";
    setExtras((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        targetStopId: defaultStopId,
        productId: "",
        quantity: 1,
        reason: "Customer demand",
        notes: "Added by operator during route pickup",
      },
    ]);
  }

  function addStockedProductToPickup(productId: string) {
    const product = productOptions.find((option) => option.id === productId && option.availableStorageQty > 0);
    const targetStopId = selectedStopIds[0] ?? stopGroups[0]?.routeStopId ?? "";
    if (!product || !targetStopId || locked || confirmed || submitting || smartPlanning || supplementalMode) return;
    setPickupTouched(true);
    setExtras((current) => [...current, {
      id: crypto.randomUUID(),
      targetStopId,
      productId,
      quantity: 1,
      reason: "Customer demand",
      notes: "Added from storage catalog during pickup",
    }]);
    setPickupSearch("");
    setRemainingOnly(false);
    setNotice(isArabic
      ? `تمت إضافة ${product.name} إلى المنتجات الإضافية. راجع الماكينة والكمية بالأسفل قبل التأكيد.`
      : `${product.name} added under Extra products. Review the destination and quantity below before confirming.`);
  }

  async function buildSmartPickup() {
    if (!routeId || locked || confirmed || prepared || remainingPickupMode || supplementalMode || pickupTouched) return;

    setSmartPlanning(true);
    setError("");
    setNotice("");

    try {
      const response = await fetch(`/api/operator/routes/${routeId}/smart-plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data: unknown = await response.json().catch(() => null);
      const payload = data && typeof data === "object" && !Array.isArray(data) ? data as ApiRow : {};
      if (!response.ok) {
        throw new Error(textOrFallback(payload.error, isArabic ? "تعذر إنشاء خطة الاستلام الذكية." : "Could not build Smart Pickup."));
      }

      const substitutions = Array.isArray(payload.substitutions) ? payload.substitutions.length : 0;
      const summary = optionalText(payload.summary);
      setNotice(
        [
          copy.smartApplied,
          substitutions > 0
            ? (isArabic ? `تم إجراء ${substitutions} تبديلات للمنتجات.` : `${substitutions} product swaps were planned.`)
            : null,
          summary,
        ].filter(Boolean).join(" "),
      );

      setCheckedPickupItemIds([]);
      if (typeof window !== "undefined") {
        try {
          if (draftKey) window.localStorage.removeItem(draftKey);
        } catch {
          // Visual-only state; the Smart Route plan is already persisted server-side.
        }
      }
      await loadPickList();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (isArabic ? "تعذر إنشاء خطة الاستلام الذكية." : "Could not build Smart Pickup."));
    } finally {
      setSmartPlanning(false);
    }
  }

  async function handleConfirm() {
    setError("");
    setNotice("");
    if (locked || confirmed || smartPlanning || submitting || hydratedRoute.current !== routeId || unresolved.size) return;
    if (!selectedStopIds.length) {
      setError(copy.chooseStop);
      return;
    }
    if(totalUnits<=0){setError(isArabic?"لا توجد منتجات للاستلام. راجع الجولة مع الإدارة أو عدّل الكميات الفعلية.":"No units to pick up. Review the route with management or enter the actual quantities.");return;}
    if (!allSelectedPickupItemsChecked) {
      setError(copy.checkAll);
      return;
    }
    if (extras.some((item) => item.quantity > 0 && !item.productId)) {
      setError(copy.chooseProduct);
      return;
    }
    if (extras.some((item) => item.productId && item.quantity > 0 && !item.targetStopId)) {
      setError(copy.chooseExtraDestination);
      return;
    }

    if (supplementalMode) {
      const supplementalItems = selectedGroups
        .flatMap((group) => group.items)
        .filter((item) => item.confirmedQty > 0)
        .map((item) => ({
          routeStopItemId: item.routeStopItemId,
          quantity: item.confirmedQty,
        }));
      if (!supplementalItems.length) {
        setError(isArabic ? "اختر كمية إضافية واحدة على الأقل للاستلام." : "Choose at least one additional unit to pick up.");
        return;
      }

      setSubmitting(true);
      try {
        const result = await confirmSupplementalRoutePickup(routeId, supplementalItems, submissionIdRef.current);
        if (!result.success) throw new Error(result.error || "Could not confirm the additional pickup.");
        setConfirmed(true);
        if (typeof window !== "undefined") {
          try {
            if (draftKey) window.localStorage.removeItem(draftKey);
          } catch {
            // Non-critical visual state.
          }
        }
        setCheckedPickupItemIds([]);
        router.push(`/operator/routes/${routeId}`);
        router.refresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not confirm the additional pickup.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const pickedItems = selectedGroups.flatMap((group) =>
      group.items.map((item) => ({
        routeStopItemId: item.routeStopItemId,
        routeStopId: item.routeStopId ?? group.routeStopId,
        machineId: item.machineId ?? group.machineId,
        productId: item.productId,
        quantity: item.confirmedQty,
        plannedQty: item.requestedQty,
        reason: item.confirmedQty !== item.requestedQty ? item.reason || "Other" : undefined,
        notes: item.notes || undefined,
      })),
    );

    const extraPayload = extras
      .filter((item) => item.productId && item.quantity > 0 && item.targetStopId)
      .map((item) => {
        const stop = stopGroups.find((group) => group.routeStopId === item.targetStopId);
        if (!stop?.machineId) throw new Error(copy.chooseExtraDestination);
        return {
          routeStopId: stop.routeStopId,
          machineId: stop.machineId,
          productId: item.productId,
          quantity: item.quantity,
          reason: item.reason || "Customer demand",
          notes: item.notes || "Added by operator during route pickup",
        };
      });

    setSubmitting(true);
    try {
      const result = await confirmPickupDirect(routeId, pickedItems, extraPayload, {
        stopIds: [...selectedStopIds],
        clientSubmissionId: submissionIdRef.current,
        acknowledgedPickupLineIds: selectedPickupItemIds.filter((id) => checkedPickupItemSet.has(id)),
      });
      if (!result.success) throw new Error(result.error || "Could not confirm pickup.");

      setConfirmed(true);
      if (typeof window !== "undefined") {
        try {
          if (draftKey) window.localStorage.removeItem(draftKey);
        } catch {
          // Non-critical visual state.
        }
      }
      setCheckedPickupItemIds([]);
      router.push(`/operator/routes/${routeId}`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not confirm pickup.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <div className="mx-auto max-w-5xl p-5 text-sm text-slate-600" aria-live="polite">{morning.status==="checking"?(isArabic?"جارٍ تحديث كميات الاستلام من XY والمخزن…":"Checking current XY stock and warehouse quantities…"):copy.loading}</div>;
  }

  if (loadedRoute !== routeId) {
    return <main className="mx-auto max-w-xl space-y-4 p-5" dir={isArabic ? "rtl" : "ltr"}>
      <h1 className="text-lg font-bold">{copy.title}</h1>
      <p role="alert">{isArabic ? "تعذر تحميل قائمة الاستلام. تأكد من الاتصال وحاول مجدداً قبل تأكيد الاستلام." : "Could not load this pickup. Check your connection and retry before confirming."}</p>
      {error && <p className="break-words text-sm">{error}</p>}
      <button className="btn-primary w-full" type="button" onClick={() => void loadPickList()}>{copy.retry}</button>
      <button className="btn-secondary w-full" type="button" onClick={() => router.push(`/operator/routes/${routeId}`)}>{copy.back}</button>
    </main>;
  }

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-3 pt-4 pb-[calc(10rem+env(safe-area-inset-bottom,0px))] sm:px-6" dir={isArabic ? "rtl" : "ltr"}>
        <VisitInspections route={routeId} ar={isArabic} />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-950 sm:text-2xl">{copy.title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{copy.subtitle}</p>
        </div>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => router.push(`/operator/routes/${routeId}`)}
        >
          {copy.back}
        </button>
      </header>

      {(!draftKey || draftFailed) && !confirmed && !locked && !prepared && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
        {isArabic ? "تعذر حفظ التعديلات على الجهاز. لا تغادر الصفحة قبل تأكيد الاستلام." : "This device could not save your draft. Stay on this page until pickup is confirmed."}
      </p>}
      {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{notice}</div> : null}
      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <div className="font-semibold">{error}</div>
          <button type="button" className="mt-2 underline" onClick={() => void loadPickList()}>{copy.retry}</button>
        </div>
      ) : null}
      {locked ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{copy.locked}</div> : null}
      {confirmed ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{copy.alreadyConfirmed}</div> : null}

      {!confirmed&&!locked&&stopGroups.length>0&&totalUnits<=0?<div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-950" role="status">{isArabic?"لا توجد منتجات مقترحة للاستلام. راجع الجولة مع الإدارة أو أدخل الكميات الفعلية.":"No units are suggested for pickup. Review the route with management or enter the actual quantities."}</div>:null}
      <section className="surface-card space-y-3" aria-label={isArabic ? "تقدم الاستلام" : "Pickup progress"}>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="min-w-0 px-1"><bdi className="block text-2xl font-bold tabular-nums text-slate-950">{selectedStopIds.length}</bdi><span className="text-xs text-slate-600">{copy.stops}</span></div>
          <div className="min-w-0 px-1"><bdi className="block text-2xl font-bold tabular-nums text-slate-950">{totalUnits}</bdi><span className="text-xs text-slate-600">{copy.units}</span></div>
          <div className="min-w-0 px-1"><bdi className="block text-2xl font-bold tabular-nums text-emerald-800">{pickedProgressCount}/{selectedPickupItemIds.length}</bdi><span className="text-xs text-slate-600">{isArabic ? "تمت المراجعة" : "Checked"}</span></div>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={isArabic ? "بنود الاستلام المراجعة" : "Checked pickup lines"} aria-valuemin={0} aria-valuemax={Math.max(1, selectedPickupItemIds.length)} aria-valuenow={pickedProgressCount}>
          <div className="h-full rounded-full bg-emerald-700" style={{ width: (selectedPickupItemIds.length ? pickedProgressCount / selectedPickupItemIds.length * 100 : 0) + "%" }} />
        </div>
        <p className="text-xs leading-5 text-slate-600">{copy.directNote}</p>
      </section>
      {!remainingPickupMode&&!supplementalMode&&!confirmed&&!locked?(
        <section className={`rounded-2xl border p-4 ${morning.status==="fresh"?"border-emerald-200 bg-emerald-50":"border-amber-200 bg-amber-50"}`} dir={isArabic?"rtl":"ltr"} aria-live="polite">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1"><h2 className="font-bold">{isArabic?"تحديث الاستلام قبل الانطلاق":"Morning pickup refresh"}</h2>
              <p className="mt-1 text-sm leading-6">{pickupTouched?(isArabic?"تم تثبيت قائمة العمل بعد بدء المراجعة. الكميات والعلامات لا تتغير تلقائياً.":"Pickup review started. Your quantities and checkmarks will not be changed automatically."):morning.status==="fresh"||morning.status==="partial"?(isArabic?"تُحدّث كميات التعبئة الآلية وفق XY والمخزون، وتبقى كميات الإدارة المعتمدة كما هي ضمن المتوفر بالمخزن. راجع الاستلام الفعلي قبل التأكيد.":"Automatic refill quantities are compared with current XY and warehouse stock. Management assignments are preserved, subject to available warehouse stock. Physically collect and review each quantity."):(isArabic?"تعذر تحديث بعض البيانات. راجع خطة الليل يدوياً؛ لا توجد قراءة حديثة مؤكدة.":"Fresh data could not be fully verified. Review the nightly quantities manually.")}</p>
              {morning.checkedAt?<p className="mt-1 text-xs text-slate-600">{isArabic?"آخر فحص":"Last check"}: {new Date(morning.checkedAt).toLocaleString(isArabic?"ar-LY":"en-GB",{timeZone:"Africa/Tripoli"})}</p>:null}
            </div>
            <button type="button" className="btn-secondary min-h-11" disabled={pickupTouched||prepared||submitting||smartPlanning} onClick={()=>void loadPickList()}>{isArabic?"تحديث الآن":"Refresh now"}</button>
          </div>
          {morning.freshCount+morning.reviewCount>0?<div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg bg-white/70 p-2">{isArabic?"خطة الليل":"Night plan"}<strong className="block text-lg">{morning.before}</strong></div>
            <div className="rounded-lg bg-white/70 p-2">{isArabic?"اقتراح الاستلام":"Suggested pickup"}<strong className="block text-lg">{morning.after}</strong></div>
            <div className="rounded-lg bg-white/70 p-2">{isArabic?"تغيرت":"Changed lines"}<strong className="block text-lg">{morning.changedCount}</strong></div>
            <div className="rounded-lg bg-white/70 p-2">{isArabic?"تحتاج مراجعة":"Manual review"}<strong className="block text-lg">{morning.reviewCount}</strong></div>
          </div>:null}
          {morning.shortageCount>0?<p className="mt-2 text-xs font-semibold text-amber-900">{isArabic?`المخزون لا يكفي لعدد ${morning.shortageCount} من البنود. لم يتم احتساب نفس الوحدات مرتين.`:`Warehouse stock limits ${morning.shortageCount} lines. Shared units are not counted twice.`}</p>:null}
          {morning.reviewCount>0?<p className="mt-2 text-xs text-amber-950">{isArabic?"الخانات المتغيرة أو غير المؤكدة تبقى على هدف الخطة الأصلية ضمن المتوفر بالمخزن. راجعها يدوياً.":"Changed or unverified layouts retain the original target, subject to warehouse availability. Review those lines manually."}</p>:null}
        </section>
      ):null}

      {!remainingPickupMode && !supplementalMode && !confirmed ? (
        <section className="rounded-2xl border border-violet-200 bg-violet-50 p-4 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="font-bold text-violet-950">{copy.smartTitle}</h2>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-violet-900">{copy.smartDescription}</p>
              <p className="mt-1 text-xs font-semibold text-violet-800">{copy.smartNoEmpty}</p>
            </div>
            <button
              type="button"
              className="min-h-12 shrink-0 rounded-xl bg-violet-700 px-5 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:bg-slate-300"
              disabled={locked || prepared || submitting || smartPlanning || pickupTouched}
              onClick={() => void buildSmartPickup()}
            >
              {smartPlanning ? copy.smartWorking : copy.smartButton}
            </button>
          </div>
          {prepared ? (
            <p className="mt-2 text-xs font-semibold text-amber-800">
              {isArabic ? "تم تجهيز لقطة الاستلام الحالية. أكّد الاستلام أو ارجع للمسار قبل إعادة التخطيط." : "The current pickup snapshot is already prepared. Confirm it or return to the route before replanning."}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-950">{copy.stops}</h2>
          <div className="flex gap-2">
            <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40" disabled={locked || confirmed || submitting || smartPlanning} onClick={() => {setPickupTouched(true);setSelectedStopIds(stopGroups.map((group) => group.routeStopId));}}>{copy.selectAll}</button>
            <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40" disabled={locked || confirmed || submitting || smartPlanning} onClick={() => {setPickupTouched(true);setSelectedStopIds([]);}}>{copy.clearAll}</button>
          </div>
        </div>
        {stopGroups.length ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {stopGroups.map((group) => {
              const isFocused = focusedStopId === group.routeStopId;
              return (
                <div key={group.routeStopId} className={`rounded-xl border p-3 ${isFocused ? "border-sky-300 bg-sky-50" : "border-slate-200"}`}>
                  <div className="flex items-start gap-3">
                    <label className="flex shrink-0 items-center gap-2 pt-0.5 text-xs font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        className="h-5 w-5"
                        checked={selectedStopSet.has(group.routeStopId)}
                        disabled={locked || confirmed || submitting || smartPlanning}
                        onChange={(event) => toggleStop(group.routeStopId, event.target.checked)}
                      />
                      <span>{copy.includeInPickup}</span>
                    </label>
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-start"
                      onClick={() => setFocusedStopId((current) => current === group.routeStopId ? null : group.routeStopId)}
                    >
                      <span className="block font-semibold text-slate-900">{group.locationName}</span>
                      <span className="block text-sm text-slate-600">{`${group.machineName}${group.machineCode !== group.machineName && group.machineCode !== "-" ? ` · ${group.machineCode}` : ""}`}</span>
                      <span className="mt-1 block text-xs font-semibold text-sky-700">{isFocused ? copy.viewing : copy.viewItems}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <p className="mt-3 text-sm text-slate-600">{copy.noItems}</p>}
        {focusedStopId ? (
          <button
            type="button"
            className="mt-3 text-sm font-semibold text-sky-700 underline"
            onClick={() => setFocusedStopId(null)}
          >
            {copy.showAllItems}
          </button>
        ) : null}
        {selectedStopIds.length > 0 && selectedStopIds.length < stopGroups.length ? (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-900">
            {copy.partialStopWarning}
          </div>
        ) : null}
      </section>

      <section className="surface-card space-y-3" aria-label={isArabic ? "تصفية منتجات الاستلام" : "Filter pickup products"}>
        {sharedProducts.length > 0 && !confirmed && !locked ? (
          <details className="rounded-xl border border-emerald-200 bg-emerald-50">
            <summary className="min-h-12 cursor-pointer p-3 text-sm font-bold text-emerald-950">
              {isArabic ? "أصناف مشتركة بين المحطات المحددة" : "Products shared across selected stops"} ({sharedProducts.length})
            </summary>
            <p className="px-3 pb-2 text-xs text-emerald-900">{isArabic
              ? "هذه كميات الخطة بدون الإضافات. راجع كل محطة وحدها بالأسفل."
              : "Planned lines only, excluding extras. Check each stop separately below."}</p>
            <ul className="divide-y divide-emerald-100">
              {sharedProducts.map(product => (
                <li key={product.id} className="bg-white p-3 text-sm last:rounded-b-xl">
                  <div className="flex flex-wrap justify-between gap-2 font-bold">
                    <bdi>{product.name}</bdi>
                    <span>{isArabic ? "المتبقي للمراجعة" : "Unchecked units"} <bdi>{product.remaining} / {product.units}</bdi></span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-2 text-xs text-slate-700">
                    {[...product.stops].map(([id, stop]) => <span key={id} className="rounded-md bg-slate-100 px-2 py-1">
                      <bdi>{stop.name}</bdi> × {stop.units}
                    </span>)}
                  </div>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {!stockKnown && !loading ? <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
          {isArabic ? "تعذر تأكيد رصيد المخزن. تحقق من الكميات على الرف." : "Storage balance unavailable. Check quantities on the shelf."}
        </p> : null}
        <h2 className="text-base font-bold text-slate-950">{isArabic ? "قائمة المنتجات" : "Product checklist"}</h2>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-700">{isArabic ? "البحث بالاسم أو الرمز، والباركود في المخزن" : "Search by name or SKU, or enter a storage barcode"}</span>
          <input type="search" className="field-input" value={pickupSearch} onChange={event => setPickupSearch(event.target.value)} placeholder={isArabic ? "ابحث عن منتج…" : "Search products…"} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" aria-pressed={!remainingOnly} className={!remainingOnly ? "btn-primary" : "btn-secondary"} onClick={() => setRemainingOnly(false)}>{isArabic ? "كل المنتجات" : "All products"}</button>
          <button type="button" aria-pressed={remainingOnly} className={remainingOnly ? "btn-primary" : "btn-secondary"} onClick={() => setRemainingOnly(true)}>{isArabic ? "غير المراجعة" : "Unchecked only"}</button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600" aria-live="polite">
          <span><bdi>{visibleLineCount}/{displayedLineCount}</bdi> {isArabic ? "بند معروض" : "lines shown"}</span>
          {pickupSearch || remainingOnly ? <button type="button" className="link-secondary min-h-10" onClick={() => {setPickupSearch(""); setRemainingOnly(false);}}>{isArabic ? "إلغاء التصفية" : "Clear filters"}</button> : null}
        </div>
        <p className="text-xs text-slate-600">{isArabic ? "التصفية للعرض فقط ولا تغير المحطات أو الكميات أو شروط تأكيد الاستلام." : "Filters change what you see, not the selected stops, quantities or required checks."}</p>
        {!supplementalMode && pickupSearch.trim() ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3" aria-label={isArabic ? "دليل المخزن" : "Storage catalog"}>
            <h3 className="text-sm font-bold text-emerald-950">{isArabic ? "دليل المخزن (حتى لو مش في خطة الجولة)" : "Storage catalog · includes products outside this route"}</h3>
            {storageSearchMatches.length ? (
              <div className="mt-2 space-y-2">
                {storageSearchMatches.map((product) => (
                  <div key={product.id} className="flex items-center justify-between gap-2 rounded-lg bg-white p-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-slate-950">{product.name}</p>
                      <p className="text-xs text-slate-600">{product.sku ? `SKU: ${product.sku} · ` : ""}{!stockKnown ? (isArabic ? "الرصيد غير مؤكد" : "Stock unverified")
                        : product.availableStorageQty > 0 ? (isArabic ? "المتاح " : "Available ") + product.availableStorageQty
                        : (isArabic ? "غير متاح للاستلام" : "None available to pick")}</p>
                    </div>
                    <button type="button" className="btn-secondary shrink-0 disabled:opacity-40"
                      disabled={!stockKnown || product.availableStorageQty <= 0 || locked || confirmed || prepared || submitting || smartPlanning || !selectedStopIds.length}
                      onClick={() => addStockedProductToPickup(product.id)}>
                      {isArabic ? "+ أضف للاستلام" : "+ Add to pickup"}
                    </button>
                  </div>
                ))}
              </div>
            ) : <p className="mt-2 text-sm text-slate-700">{isArabic ? "لم نجد الصنف في القائمة المتاحة. جرّب الرمز أو الباركود." : "No match in this list. Try the SKU or barcode."}</p>}
            <p className="mt-2 text-xs text-slate-700">{isArabic ? "اختيار المنتج يضيفه كبند إضافي. راجع الوجهة والكمية قبل التأكيد؛ لا يتم الخصم من المخزن إلا عند تأكيد الاستلام." : "Adding a product creates an extra pickup line. Review its machine and quantity below; stock is deducted only when pickup is confirmed."}</p>
          </div>
        ) : null}
      </section>
      {!visibleGroups.length ? <div className="surface-card text-center text-sm text-slate-600" role="status">{isArabic ? "لا توجد بنود في العرض الحالي." : "No lines in the current view."}</div> : null}
      {visibleGroups.map(({group, visibleItems}) => {
        const stopItemIds = group.items.map((item) => item.routeStopItemId);
        const stopPickedCount = stopItemIds.filter((id) => checkedPickupItemIds.includes(id)).length;
        return (
          <section key={group.routeStopId} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
              <div>
                <h2 className="font-bold text-slate-950">{group.locationName}</h2>
                <p className="text-sm text-slate-600">{[...new Set([group.machineName, group.machineCode])]
                  .filter(label => label && label !== "-" && label !== group.locationName).join(" · ")}</p>
              </div>
              <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-700 shadow-sm">{copy.progress} {stopPickedCount}/{group.items.length}</span>
            </div>
            <div className="divide-y divide-slate-100">
              {visibleItems.map((item) => {
                const product = productById.get(item.productId);
                const packaging = { caseQuantity: item.caseQuantity, productName: item.productName, category: item.productCategory };
                const adjusted = item.confirmedQty !== item.requestedQty;
                const stockWarning = stockKnown && item.confirmedQty > item.availableStorageQty;
                const isPicked = checkedPickupItemIds.includes(item.routeStopItemId);
                return (
                  <div key={item.routeStopItemId} className={`p-4 transition ${isPicked ? "bg-emerald-50/70" : ""}`}>
                    <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-3 sm:grid-cols-[44px_3rem_minmax(0,1fr)_11rem] sm:items-start">
                      <button
                        type="button"
                        aria-pressed={isPicked}
                        aria-label={`${isArabic ? "مراجعة" : "Check"} ${item.productName}`}
                        onClick={() => togglePickedProgress(item.routeStopItemId)}
                        disabled={locked || confirmed || submitting || smartPlanning}
                        className={`row-span-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border text-lg font-black sm:row-span-1 ${isPicked ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 bg-white text-transparent"}`}
                      >
                        ✓
                      </button>
                      <div className="hidden sm:block"><ProductThumbnail imageUrl={product?.imageUrl} name={item.productName} size="md" /></div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="sm:hidden"><ProductThumbnail imageUrl={product?.imageUrl} name={item.productName} size="md" /></div>
                          <div className="min-w-0 break-words font-semibold text-slate-950">{item.productName}</div>
                          {isPicked ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">{copy.picked}</span> : null}
                        </div>
                        <div className="mt-1 space-y-1 text-xs text-slate-600">
                          {supplementalMode ? (
                            <>
                              <div>{copy.alreadyPicked}: <b>{formatProductQuantity(item.alreadyPickedQty, packaging, quantityOptions)}</b></div>
                              <div>{copy.newTotal}: <b>{formatProductQuantity(item.totalPlannedQty, packaging, quantityOptions)}</b></div>
                              <div>{copy.planned}: <b>+{formatProductQuantity(item.requestedQty, packaging, quantityOptions)}</b></div>
                            </>
                          ) : (
                            <div>{copy.planned}: <b>{formatProductQuantity(item.requestedQty, packaging, quantityOptions)}</b></div>
                          )}
                          <div>{copy.available}: <b>{stockKnown ? formatProductQuantity(item.availableStorageQty, packaging, quantityOptions) : "—"}</b></div>
                          {item.source==="manual_admin_assignment"?<div className="rounded-md bg-blue-50 px-2 py-1 font-semibold text-blue-900">{isArabic?"تعيين الإدارة — لا يُخفض تلقائياً":"Management assignment — not automatically reduced"}{item.morning?.warehouseLimited?(isArabic?" · محدود بالمخزن":" · warehouse limited"):null}</div>:item.morning?<div className={`rounded-md px-2 py-1 font-semibold ${isFreshMorningRecommendation(item.morning.reason)&&!item.morning.warehouseLimited?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-900"}`}>
                            {isArabic?"اقتراح الصباح":"Morning suggestion"}: {item.morning.plannedQty} → {item.morning.pickupQty}
                            {item.morning.warehouseLimited?(isArabic?" · محدود بالمخزن":" · warehouse limited"):null}
                            {!isFreshMorningRecommendation(item.morning.reason)?(isArabic?" · تحقق يدوياً":" · manual review"):null}
                          </div>:null}
                          {item.sku ? <div>SKU: {item.sku}</div> : null}
                        </div>
                      </div>
                      <div className="col-start-2 min-w-0 w-full max-w-48 sm:col-start-auto sm:max-w-none" dir="ltr">
                        <div className="mb-1 text-start text-xs font-semibold text-slate-700" dir={isArabic ? "rtl" : "ltr"}>{copy.pickup}</div>
                        <QuantityStepper value={item.confirmedQty} min={0} disabled={locked || confirmed || submitting || smartPlanning} onChange={(value) => updateItem(item.routeStopItemId, { confirmedQty: value })} inputLabel={item.productName} />
                        <div className="mt-1 text-[11px] leading-4 text-slate-500">{formatProductQuantity(item.confirmedQty, packaging, quantityOptions)}</div>
                      </div>
                    </div>
                    {item.confirmedQty < item.requestedQty ? (
                      <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm font-semibold text-amber-950">
                        {isArabic ? "ناقص عن الخطة " : "Short of plan by "}{item.requestedQty - item.confirmedQty}
                        {isArabic ? " · راجع السبب قبل التأكيد" : " · Check the reason before confirming"}
                      </p>
                    ) : null}
                    {stockWarning ? <p className="mt-2 text-xs font-medium text-amber-700">{copy.stockWarning}</p> : null}
                    {adjusted ? (
                      <div className="mt-3 grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
                        <label>
                          <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.reason}</span>
                          <select className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={item.reason} disabled={locked || confirmed || submitting || smartPlanning} onChange={(event) => updateItem(item.routeStopItemId, { reason: event.target.value })}>
                            <option value="Product not available in storage">{isArabic ? "المنتج غير متوفر في المخزن" : "Product not available in storage"}</option>
                            <option value="Product not in operator bag">{isArabic ? "المنتج مش في الحقيبة" : "Product not in operator bag"}</option>
                            <option value="Product expired/damaged">{isArabic ? "المنتج منتهي أو تالف" : "Product expired/damaged"}</option>
                            <option value="Customer demand">{isArabic ? "طلب الزبائن" : "Customer demand"}</option>
                            <option value="Other">{isArabic ? "سبب آخر" : "Other"}</option>
                          </select>
                        </label>
                        <label>
                          <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.notes}</span>
                          <input className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={item.notes} disabled={locked || confirmed || submitting || smartPlanning} onChange={(event) => updateItem(item.routeStopItemId, { notes: event.target.value })} />
                        </label>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {!supplementalMode ? (
      <section id="pickup-extras" className="scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-950">{copy.extras}</h2>
            <p className="mt-1 text-xs text-slate-600">{copy.extraNote}</p>
          </div>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-40" disabled={locked || confirmed || submitting || smartPlanning || !stopGroups.length} onClick={addExtraRow}>+ {copy.addExtra}</button>
        </div>

        <div className="mt-3 space-y-3">
          {extras.map((item) => {
            const selected = productById.get(item.productId);
            return (
              <div key={item.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                {unresolved.has(item.id) && <p className="mb-2 text-sm font-semibold text-amber-900">
                  {!item.productId ? copy.chooseProduct : copy.chooseExtraDestination}
                </p>}
                <div className="grid gap-3 sm:grid-cols-3">
                  <label>
                    <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.product}</span>
                    <select className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={item.productId} disabled={locked || confirmed || submitting || smartPlanning} onChange={(event) => updateExtra(item.id, { productId: event.target.value })}>
                      <option value="">—</option>
                      {productOptions.map((product) => <option key={product.id} value={product.id}>{product.name}{product.sku ? ` · ${product.sku}` : ""}</option>)}
                    </select>
                    {selected ? <span className="mt-1 block text-xs text-slate-500">{copy.available}: {stockKnown ? formatProductQuantity(selected.availableStorageQty, { caseQuantity: selected.caseQuantity, productName: selected.name, category: selected.category }, quantityOptions) : "—"}</span> : null}
                  </label>

                  <label>
                    <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.destination}</span>
                    <select className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={selectedStopSet.has(item.targetStopId) ? item.targetStopId : ""} disabled={locked || confirmed || submitting || smartPlanning} onChange={(event) => updateExtra(item.id, { targetStopId: event.target.value })}>
                      <option value="">{copy.chooseDestination}</option>
                      {selectedGroups.map((group) => <option key={group.routeStopId} value={group.routeStopId}>{group.locationName} · {group.machineName}</option>)}
                    </select>
                  </label>

                  <label>
                    <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.quantity}</span>
                    <QuantityStepper value={item.quantity} min={0} disabled={locked || confirmed || submitting || smartPlanning} onChange={(value) => updateExtra(item.id, { quantity: value })} inputLabel={copy.quantity} />
                    {selected ? <span className="mt-1 block text-xs text-slate-500">{formatProductQuantity(item.quantity, { caseQuantity: selected.caseQuantity, productName: selected.name, category: selected.category }, quantityOptions)}</span> : null}
                  </label>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label>
                    <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.reason}</span>
                    <select className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={item.reason} disabled={locked || confirmed || submitting || smartPlanning} onChange={(event) => updateExtra(item.id, { reason: event.target.value })}>
                      <option value="Customer demand">{isArabic ? "طلب الزبائن" : "Customer demand"}</option>
                      <option value="Product not available in storage">{isArabic ? "المنتج غير متوفر في المخزن" : "Product not available in storage"}</option>
                      <option value="Product expired/damaged">{isArabic ? "المنتج منتهي أو تالف" : "Product expired/damaged"}</option>
                      <option value="Other">{isArabic ? "سبب آخر" : "Other"}</option>
                    </select>
                  </label>
                  <label>
                    <span className="mb-1 block text-xs font-semibold text-slate-700">{copy.notes}</span>
                    <input className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" value={item.notes} disabled={locked || confirmed || submitting || smartPlanning} onChange={(event) => updateExtra(item.id, { notes: event.target.value })} />
                  </label>
                </div>

                <button type="button" className="mt-3 text-sm font-semibold text-red-700 disabled:opacity-40" disabled={locked || confirmed || submitting || smartPlanning} onClick={() => {setPickupTouched(true);setExtras((current) => current.filter((row) => row.id !== item.id));}}>{copy.remove}</button>
              </div>
            );
          })}
        </div>
      </section>
      ) : null}

      <section className="surface-card">
        <h2 className="font-bold text-slate-950">{copy.summary}</h2>
        {shortages.length > 0 && !confirmed && !locked && <div role="status" className="my-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
          <strong>{isArabic ? "راجع الكميات لكل المحطات المحددة مع الإضافات" : "Check combined quantities across selected stops and extras"}</strong>
          {shortages.map(row => <p key={row.id} className="mt-1 break-words">
            <bdi>{row.name}</bdi> · {isArabic ? `المطلوب ${row.units}، المتاح ${row.available}، الناقص ${row.short}` : `${row.units} requested, ${row.available} available, ${row.short} short`}
          </p>)}
        </div>}
        <p className="mt-1 text-sm text-slate-700">{selectedStopIds.length} {copy.stops} · {totalUnits} {copy.units}</p>
        <p className="mt-1 text-sm text-slate-700">{copy.progress} {pickedProgressCount}/{selectedPickupItemIds.length}</p>
        {!supplementalMode && extras.filter((item) => item.productId && item.quantity > 0 && !unresolved.has(item.id)).length ? (
          <div className="mt-3 rounded-xl bg-slate-50 p-3">
            <div className="text-xs font-bold text-slate-700">{copy.extras}</div>
            <div className="mt-2 space-y-1 text-sm">
              {extras.filter((item) => item.productId && item.quantity > 0 && !unresolved.has(item.id)).map((item) => {
                const product = productById.get(item.productId);
                const stop = stopGroups.find((group) => group.routeStopId === item.targetStopId);
                return <div key={item.id}>+ {product?.name ?? item.productId} × {item.quantity} → {stop ? `${stop.locationName} · ${stop.machineName}` : copy.chooseDestination}</div>;
              })}
            </div>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-slate-600">{copy.directNote}</p>
      </section>

      <div className="sticky bottom-0 z-20 -mx-3 border-t border-slate-200 bg-white/95 px-3 pt-3 pb-[calc(.75rem+env(safe-area-inset-bottom,0px))] backdrop-blur sm:-mx-6 sm:px-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-slate-900">{selectedStopIds.length} {copy.stops} · {totalUnits} {copy.units}</div>
            <div className="text-xs text-slate-600">{copy.progress} <bdi>{pickedProgressCount}/{selectedPickupItemIds.length}</bdi>{!allSelectedPickupItemsChecked && selectedPickupItemIds.length ? ` · ${isArabic ? "متبقي" : "Remaining"} ${selectedPickupItemIds.length - pickedProgressCount}` : ""}</div>
          </div>
          {unresolved.size > 0 && !confirmed && !locked ? (
            <a href="#pickup-extras" className="btn-secondary min-h-12 text-center">
              {isArabic ? "راجع المنتج الإضافي ومحطته" : "Review extra products and destinations"} ({unresolved.size})
            </a>
          ) : <button type="button" className="btn-primary w-full text-base sm:w-auto" disabled={submitting || locked || confirmed || !selectedStopIds.length || !stopGroups.length || !allSelectedPickupItemsChecked || smartPlanning || totalUnits<=0} onClick={() => void handleConfirm()}>{submitting ? copy.confirming : copy.confirm}</button>}
        </div>
      </div>
    </main>
  );
}
