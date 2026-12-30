"use client";

import { Fragment, FormEvent, KeyboardEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { tripoliRouteDate } from "@/lib/tripoli-route-date";
import { DraftRestoreBanner, DraftSaveStatus, useDraftKey, useLocalDraft } from "@/components/LocalDraft";
import { ProductThumbnail } from "@/components/ProductThumbnail";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { RefillCoverageReview } from "@/lib/refill-coverage-review";
import type { RouteRecommendationDiagnostics } from "@/app/routes/new/types";
import { FormField, FormSection, SecondaryButton } from "@/components/ui";
import { useLanguage } from "@/components/I18nProvider";
import { formatMachineDisplayName } from "@/lib/machine-site-display";
import { filterRouteMachineChoices } from "@/lib/route-machine-choice-filter";
import { comparePickupProductRows, groupRouteItemsForDisplay } from "@/lib/route-pickup-checklist";
import { availableRouteStockForMachine, remainingRouteStock } from "@/lib/route-stock-allocation";
import { refreshXyRoutePlanningDataAction } from "@/lib/xy-vms-actions";
import { XyRefillReview } from "./XyRefillReview";
import type { XyEvidencePlan } from "@/lib/xy-refill-evidence";

type Operator = {
  id: string;
  full_name: string;
  role?: string | null;
};

type Machine = {
  id: string;
  name: string;
  machine_display_name?: string | null;
  machine_code: string;
  location_name?: string | null;
};

type MachinePlanogramRow = {
  id: string;
  machine_id: string;
  slot_code: string | null;
  product_id: string | null;
  par_qty: number | null;
  min_qty: number | null;
};

type Recommendation = {
  recommendation_key: string;
  machine_slot_id: string | null;
  machine_id: string;
  machine_name: string;
  machine_code: string;
  slot_code: string | null;
  product_id: string;
  product_name: string;
  current_qty: number;
  capacity: number | null;
  par_qty: number | null;
  suggested_qty: number | null;
  available_storage_qty: number;
  final_qty_to_take: number | null;
  priority?: string | null;
  source_file_name?: string | null;
  source_uploaded_at?: string | null;
};

type ProductPickOption = {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  brand: string | null;
  imageUrl?: string | null;
  storageQty: number;
  availableQty: number;
  storageKnown: boolean;
};

type PlannedStock = {
  productId: string;
  quantity: number;
  available: number;
  storageKnown: boolean;
  recommendationQty: number;
  manualQty: number;
};

type StockValidationIssue = {
  product_id: string;
  product_name: string;
  selected_qty: number;
  available_qty: number;
  shortage_qty: number;
};

type RecommendationGroup = {
  groupKey: string;
  machineId: string;
  machineName: string;
  machineCode: string;
  locationName: string | null;
  productId: string;
  productName: string;
  productCategory: string | null;
  recommendationKeys: string[];
  rows: Recommendation[];
  slotsCount: number;
  currentTotal: number;
  targetTotal: number;
  recommendedTotal: number;
  defaultFinalTakeTotal: number;
  storageAvailable: number;
  storageKnown: boolean;
  priority: string;
};

type SmartRouteSlotAllocation = {
  machine_slot_id?: string | null;
  slot_code?: string | null;
  current_qty?: number;
  observed_current_qty?: number;
  target_qty?: number;
  capacity?: number;
  recommended_take_qty?: number;
  final_take_qty?: number;
  allocation_kind?: "slot";
  transition_mode?: "none" | "empty_lane" | "replace_now";
  substituted?: boolean;
  from_product_id?: string;
  from_product_name?: string;
  return_current_qty?: number;
};

type ManualStopItem = {
  machineId: string;
  productId: string;
  quantity: number;
  machineSlotId?: string | null;
  slotCode?: string | null;
  source?: "smart_ai_plan";
  notes?: string | null;
  slotAllocations?: SmartRouteSlotAllocation[];
};

type SmartPlanSubstitution = {
  machineId: string;
  slotCode: string;
  fromProductId: string;
  fromProductName: string;
  toProductId: string;
  toProductName: string;
  quantity: number;
  reason: string;
  confidence: "high" | "medium" | "low";
  transitionMode?: "empty_lane" | "replace_now";
  returnCurrentQty?: number;
  projectedQtyAtNextService?: number;
  transitionFloorQty?: number;
};

type SmartPlanResponse = {
  plannerMode: "ai" | "deterministic_fallback";
  model: string | null;
  summary: string;
  demandSource: "xy_live_sales" | "xy_live_sales_plus_stock_depletion" | "xy_stock_depletion";
  manualStopItems: ManualStopItem[];
  substitutions: SmartPlanSubstitution[];
  merchandisingReview?: Array<{machineId:string;machineName:string;slotCode:string;fromProductName:string;toProductName:string;currentQty:number;quantity:number;kind:"expand_seller"|"return_product";reason:string;laneCapacity:number;currentProductCapacity:number;proposedProductCapacity:number;forecastTarget:number}>;
  assortmentOpportunities?: Array<{machineId:string;machineName:string;slotCode:string;fromProductName:string;toProductName:string;currentQty:number;quantity:number;mode:"empty_lane"|"owner_review";reason:string}>;
  warnings: string[];
  autoDemandRisk?: Array<{machineId:string;name:string;stockPercent:number|null;lastCompletedAt:string|null;estimatedNetProfitAtRisk:number|null;rawSkuProfitAtRisk:number|null;protectedProfit:number|null;selected:boolean;pickupUnits:number;reason:string}>;
  freshness: {
    xyOutcome: string;
    latestStockAt: string | null;
    latestSalesAt?: string | null;
    salesSyncOutcome?: string;
    generatedAt: string;
  };
};

type RouteBuilderStep = "details" | "machines" | "products" | "review";

type RouteCreateDraft = {
  builderStep: RouteBuilderStep;
  routeDate: string;
  creationMode: "full" | "stops_only";
  assignmentMode: "unassigned" | "assigned";
  operatorId: string;
  machineIds: string[];
  recommendationKeys: string[];
  finalTakeByRecommendationGroup: Record<string, number>;
  manualStopItems: ManualStopItem[];
  manualMachineId: string;
  search: string;
  barcode: string;
  recommendationMachineFilter: string;
  recommendationPriorityFilter: string;
  recommendationSearch: string;
  showNoRefillNeeded: boolean;
  expandedRecommendationGroups: string[];
  recommendationPage: number;
  adminOverride: boolean;
  notFoundQuery: string;
};

const RECOMMENDATION_PAGE_SIZE = 50;
const priorityOrder = ["critical", "high", "medium", "low"] as const;
const priorityRank = new Map(priorityOrder.map((priority, index) => [priority, priorityOrder.length - index]));

function priorityScore(priority: string | null | undefined) {
  return priorityRank.get(String(priority ?? "low").toLowerCase() as (typeof priorityOrder)[number]) ?? 0;
}

function highestPriority(current: string | null | undefined, next: string | null | undefined) {
  const normalizedCurrent = String(current ?? "low").toLowerCase();
  const normalizedNext = String(next ?? "low").toLowerCase();
  return priorityScore(normalizedNext) > priorityScore(normalizedCurrent) ? normalizedNext : normalizedCurrent;
}

function recommendationQuantity(row: Recommendation) {
  return Math.max(0, recommendationTarget(row) - unitQuantity(row.current_qty));
}

function recommendationTarget(row: Recommendation) {
  return unitQuantity(row.capacity ?? row.par_qty);
}

function formatRecommendationQty(value: number | null | undefined) {
  return value === null || value === undefined ? "Capacity missing" : value;
}

function locationLabel(value: string | null | undefined) {
  return optionalLocationLabel(value) || "Location not linked";
}

function optionalLocationLabel(value: string | null | undefined) {
  const label = String(value ?? "").trim();
  if (["unknown", "unknown location", "no location", "-"].includes(label.toLowerCase())) return "";
  return label;
}

function machineLabel(machine: Machine | null | undefined) {
  if (!machine) return "Unknown machine";
  return formatMachineDisplayName(machine, { includeArea: true });
}

function machineMetaLabel(machine: Machine) {
  return [machine.machine_code, optionalLocationLabel(machine.location_name)].filter(Boolean).join(" · ");
}

function recommendationReasonSummary(group: RecommendationGroup) {
  const reasons: string[] = [];
  if (group.currentTotal <= 0) reasons.push("Machine is empty");
  if (group.currentTotal > 0 && group.currentTotal < group.targetTotal) reasons.push(`Current ${group.currentTotal} is below target ${group.targetTotal}`);
  if (group.rows.some((row) => String(row.priority ?? "").toLowerCase() === "critical")) reasons.push("At least one slot is critical");
  if (group.rows.some((row) => String(row.priority ?? "").toLowerCase() === "high")) reasons.push("At least one slot is below minimum");
  if (group.slotsCount > 1) reasons.push(`Spread across ${group.slotsCount} slots`);
  return reasons.length ? reasons.slice(0, 2).join(" - ") : `Refill up to ${group.targetTotal} units`;
}

function unitQuantity(value: unknown) {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function stockErrorMessage(issues: StockValidationIssue[]) {
  return [
    "These products exceed available storage stock:",
    ...issues.map((issue) => `- ${issue.product_name}: selected ${issue.selected_qty}, available ${issue.available_qty}, shortage ${issue.shortage_qty}`),
  ].join("\n");
}

function productMatchesSearch(product: ProductPickOption, query: string) {
  return [product.name, product.sku, product.barcode, product.category, product.brand]
    .some((value) => String(value ?? "").toLowerCase().includes(query));
}

function hasKnownStorage(value: unknown) {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

function defaultRecommendationFinalTake(recommendedTotal: number, storageAvailable: number, storageKnown: boolean) {
  if (!storageKnown || storageAvailable <= 0) return 0;
  return Math.min(recommendedTotal, storageAvailable);
}

function tr(locale: "ar" | "en", en: string, ar: string) {
  return locale === "ar" ? ar : en;
}

export function RouteCreateForm({
  operators,
  machines,
  recommendations,
  diagnostics,
  machinePlanogramRows,
  unmappedXyProductSlots = [],
  refillCoverageReviews = [],
  products,
  recentProductIds: _recentProductIds,
  allowAdminOverride,
  defaultRouteDate,
  preparedPlan=null,
  availabilityWarnings,
  fullRouteAvailable,
}: {
  operators: Operator[];
  machines: Machine[];
  recommendations: Recommendation[];
  diagnostics: RouteRecommendationDiagnostics;
  machinePlanogramRows: MachinePlanogramRow[];
  refillCoverageReviews?: RefillCoverageReview[];
  unmappedXyProductSlots?: Array<{ machineId: string; slotCode: string; xyProductName: string; currentQty: number | null; capacity: number | null }>;
  storageInventory: { product_id: string; product_name: string; quantity_on_hand: number }[];
  products: ProductPickOption[];
  recentProductIds: string[];
  allowAdminOverride: boolean;
  defaultRouteDate: string;
  preparedPlan?: (SmartPlanResponse & {autoMachineIds:string[];autoOperatorId:string}) | null;
  availabilityWarnings: string[];
  fullRouteAvailable: boolean;
  }) {
  const router = useRouter();
  const { locale } = useLanguage();
  const saveErrorRef = useRef<HTMLDivElement | null>(null);
  const initialPrepared=fullRouteAvailable&&preparedPlan&&operators.some(o=>o.id===preparedPlan.autoOperatorId)&&preparedPlan.autoMachineIds.every(id=>machines.some(m=>m.id===id))&&preparedPlan.manualStopItems.every(item=>products.some(p=>p.id===item.productId))?preparedPlan:null;
  const [builderStep, setBuilderStep] = useState<RouteBuilderStep>(initialPrepared?"products":"details");
  const [routeDate, setRouteDate] = useState(defaultRouteDate);
  const [creationMode, setCreationMode] = useState<"full" | "stops_only">(fullRouteAvailable ? "full" : "stops_only");
  const [assignmentMode, setAssignmentMode] = useState<"unassigned" | "assigned">("assigned");
  const [operatorId, setOperatorId] = useState(initialPrepared?.autoOperatorId??"");
  const [machineIds, setMachineIds] = useState<string[]>(initialPrepared?.autoMachineIds??[]);
  const [machineChoiceSearch,setMachineChoiceSearch]=useState("");
  const [selectedMachinesOnly,setSelectedMachinesOnly]=useState(false);
  const visibleMachineChoices=useMemo(()=>filterRouteMachineChoices(machines,machineChoiceSearch,selectedMachinesOnly,machineIds),[machines,machineChoiceSearch,selectedMachinesOnly,machineIds]);
  const [recommendationKeys, setRecommendationKeys] = useState<string[]>([]);
  const [finalTakeByRecommendationGroup, setFinalTakeByRecommendationGroup] = useState<Record<string, number>>({});
  const [manualStopItems, setManualStopItems] = useState<ManualStopItem[]>(initialPrepared?.manualStopItems??[]);
  const [smartPlanning, setSmartPlanning] = useState(false);
  const [smartPlan, setSmartPlan] = useState<SmartPlanResponse | null>(initialPrepared);
  const [xyReviewedFingerprint, setXyReviewedFingerprint] = useState<string | null>(null);
  const [manualMachineId, setManualMachineId] = useState(initialPrepared?.autoMachineIds[0]??"");
  const [search, setSearch] = useState("");
  const [barcode, setBarcode] = useState("");
  const [recommendationMachineFilter, setRecommendationMachineFilter] = useState("");
  const [recommendationPriorityFilter, setRecommendationPriorityFilter] = useState("");
  const [recommendationSearch, setRecommendationSearch] = useState("");
  const [showNoRefillNeeded, setShowNoRefillNeeded] = useState(false);
  const [expandedRecommendationGroups, setExpandedRecommendationGroups] = useState<string[]>([]);
  const [expandedRecommendationFamilyKeys, setExpandedRecommendationFamilyKeys] = useState<Record<string, boolean>>({});
  const [recommendationPage, setRecommendationPage] = useState(1);
  const [adminOverride, setAdminOverride] = useState(false);
  const [notFoundQuery, setNotFoundQuery] = useState("");
  const [error, setError] = useState("");
  const [stockErrors, setStockErrors] = useState<StockValidationIssue[]>([]);
  const [scrollErrorIntoView, setScrollErrorIntoView] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uncertainRouteSave, setUncertainRouteSave] = useState(false);
  const [storedRouteRecovery, setStoredRouteRecovery] = useState<"none" | "ready" | "id_only">("none");
  const routeSaveInFlightRef = useRef(false);
  const routeSaveCompletedRef = useRef(false);
  const routeCreateRequestIdRef = useRef("");
  const frozenRouteRequestRef = useRef<Record<string, unknown> | null>(null);
  const [xyRefreshStatus, setXyRefreshStatus] = useState<"refreshing" | "fresh" | "warning">("refreshing");
  const [xyRefreshMessage, setXyRefreshMessage] = useState(tr(locale, "Refreshing XY lane quantities automatically…", "يتم تحديث كميات فتحات XY تلقائيًا…"));
  const xyRefreshStarted = useRef(false);
  const deferredSearch = useDeferredValue(search);
  const deferredRecommendationSearch = useDeferredValue(recommendationSearch);
  const draftKey = useDraftKey("route", [initialPrepared?"prepared":"new"]);

  // A lost network response can be followed by a browser refresh. Restore
  // the exact original request, not merely the UUID; otherwise a new draft
  // could accidentally be submitted using an old route ID.
  useEffect(() => {
    let id = "";
    let raw = "";
    try {
      id = window.sessionStorage.getItem("snacky:route-create-id:v1") ?? "";
      raw = window.sessionStorage.getItem("snacky:route-create-payload:v1") ?? "";
    } catch { return; }
    const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!validId.test(id)) return;
    routeCreateRequestIdRef.current = id;
    let recovery: "ready" | "id_only" = "id_only";
    try {
      const record = JSON.parse(raw) as Record<string, unknown>;
      if (record && record.clientRouteId === id && typeof record.routeDate === "string"
        && ["full","stops_only"].includes(String(record.creationMode ?? ""))
        && Array.isArray(record.machineIds)) {
        frozenRouteRequestRef.current = record;
        recovery = "ready";
      }
    } catch { /* A partial saved request is never silently reused. */ }
    const timer = window.setTimeout(() => {
      setStoredRouteRecovery(recovery);
      setUncertainRouteSave(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (xyRefreshStarted.current) return;
    xyRefreshStarted.current = true;
    let cancelled = false;

    const refresh = async () => {
      try {
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const result = await refreshXyRoutePlanningDataAction();
          if (cancelled) return;
          if (result.outcome === "in_progress") {
            setXyRefreshStatus("refreshing");
            setXyRefreshMessage(tr(locale, "Another automatic XY refresh is running. Waiting for its verified quantities…", "تحديث XY تلقائي آخر قيد التشغيل. جارٍ انتظار الكميات المؤكدة…"));
            await new Promise<void>((resolve) => window.setTimeout(resolve, 15_000));
            if (cancelled) return;
            continue;
          }
          if (result.outcome === "refreshed") {
            setXyRefreshStatus("fresh");
            setXyRefreshMessage(tr(locale, "XY lane quantities refreshed. Updating the route plan…", "تم تحديث كميات فتحات XY. يتم تحديث خطة الجولة…"));
            router.refresh();
            return;
          }
          const alreadyFresh = result.outcome === "already_fresh";
          if (alreadyFresh && attempt > 0) {
            setXyRefreshStatus("fresh");
            setXyRefreshMessage(tr(locale, "XY lane quantities are current. Updating the route plan…", "كميات فتحات XY محدثة. يتم تحديث خطة الجولة…"));
            router.refresh();
            return;
          }
          setXyRefreshStatus(alreadyFresh ? "fresh" : "warning");
          setXyRefreshMessage(alreadyFresh
            ? tr(locale, "XY lane quantities are current.", "كميات فتحات XY محدثة.")
            : tr(locale, "Could not refresh XY right now. The latest verified snapshot remains in use; stale data will not be auto-applied.", "تعذر تحديث XY الآن. سيستمر استخدام آخر لقطة مؤكدة، ولن يتم تطبيق البيانات القديمة تلقائيًا."));
          return;
        }
        setXyRefreshStatus("warning");
        setXyRefreshMessage(tr(locale, "XY is still refreshing. Reload this page shortly; stale quantities will not be auto-applied.", "لا يزال تحديث XY قيد التشغيل. أعد تحميل الصفحة بعد قليل؛ لن يتم تطبيق الكميات القديمة تلقائيًا."));
      } catch {
        if (cancelled) return;
        setXyRefreshStatus("warning");
        setXyRefreshMessage(tr(locale, "Could not refresh XY right now. The latest verified snapshot remains in use; stale data will not be auto-applied.", "تعذر تحديث XY الآن. سيستمر استخدام آخر لقطة مؤكدة، ولن يتم تطبيق البيانات القديمة تلقائيًا."));
      }
    };

    void refresh();

    return () => {
      cancelled = true;
    };
  }, [locale, router]);

  const routeDraft = useMemo<RouteCreateDraft>(() => ({
    builderStep,
    routeDate,
    creationMode,
    assignmentMode,
    operatorId,
    machineIds,
    recommendationKeys,
    finalTakeByRecommendationGroup,
    manualStopItems,
    manualMachineId,
    search,
    barcode,
    recommendationMachineFilter,
    recommendationPriorityFilter,
    recommendationSearch,
    showNoRefillNeeded,
    expandedRecommendationGroups,
    recommendationPage,
    adminOverride,
    notFoundQuery,
  }), [
    adminOverride,
    assignmentMode,
    barcode,
    builderStep,
    creationMode,
    expandedRecommendationGroups,
    finalTakeByRecommendationGroup,
    machineIds,
    manualMachineId,
    manualStopItems,
    notFoundQuery,
    operatorId,
    recommendationKeys,
    recommendationMachineFilter,
    recommendationPage,
    recommendationPriorityFilter,
    recommendationSearch,
    routeDate,
    search,
    showNoRefillNeeded,
  ]);

  const shouldSaveRouteDraft = useCallback((draft: RouteCreateDraft) => {
    return Boolean(
      draft.routeDate !== defaultRouteDate ||
        draft.builderStep !== "details" ||
        draft.creationMode !== (fullRouteAvailable ? "full" : "stops_only") ||
        draft.assignmentMode !== "assigned" ||
        draft.operatorId ||
        draft.machineIds.length ||
        draft.recommendationKeys.length ||
        Object.keys(draft.finalTakeByRecommendationGroup).length ||
        draft.manualStopItems.length ||
        draft.manualMachineId ||
        draft.search ||
        draft.barcode ||
        draft.recommendationMachineFilter ||
        draft.recommendationPriorityFilter ||
        draft.recommendationSearch ||
        draft.showNoRefillNeeded ||
        draft.expandedRecommendationGroups.length ||
        draft.recommendationPage !== 1 ||
        draft.adminOverride ||
        draft.notFoundQuery
    );
  }, [defaultRouteDate, fullRouteAvailable]);

  const localDraft = useLocalDraft<RouteCreateDraft>({
    key: draftKey,
    value: routeDraft,
    shouldSave: shouldSaveRouteDraft,
    onRestore: (draft) => {
      const restoredCreationMode = !fullRouteAvailable || draft.creationMode === "stops_only" ? "stops_only" : "full";
      const restoredMachineIds = Array.isArray(draft.machineIds) ? draft.machineIds : [];
      const restoredStep: RouteBuilderStep = ["details", "machines", "products", "review"].includes(draft.builderStep) ? draft.builderStep : "details";
      setBuilderStep(restoredCreationMode === "stops_only" && restoredStep === "products" ? "machines" : restoredStep);
      setRouteDate(draft.routeDate || defaultRouteDate);
      setCreationMode(restoredCreationMode);
      setAssignmentMode(draft.assignmentMode === "assigned" ? "assigned" : "unassigned");
      setOperatorId(draft.operatorId ?? "");
      setMachineIds(restoredMachineIds);
      // Route creation now has one machine-scoped product plan. Legacy drafts must not
      // restore the old separate recommendation selection and double-count quantities.
      setRecommendationKeys([]);
      setFinalTakeByRecommendationGroup({});
      setManualStopItems((Array.isArray(draft.manualStopItems) ? draft.manualStopItems : []).filter((item) => restoredMachineIds.includes(item.machineId)));
      setManualMachineId(restoredMachineIds.includes(draft.manualMachineId) ? draft.manualMachineId : restoredMachineIds[0] ?? "");
      setSearch(draft.search ?? "");
      setBarcode(draft.barcode ?? "");
      setRecommendationMachineFilter(draft.recommendationMachineFilter ?? "");
      setRecommendationPriorityFilter(draft.recommendationPriorityFilter ?? "");
      setRecommendationSearch(draft.recommendationSearch ?? "");
      setShowNoRefillNeeded(Boolean(draft.showNoRefillNeeded));
      setExpandedRecommendationGroups(Array.isArray(draft.expandedRecommendationGroups) ? draft.expandedRecommendationGroups : []);
      setRecommendationPage(Math.max(1, Number(draft.recommendationPage ?? 1)));
      setAdminOverride(Boolean(draft.adminOverride));
      setNotFoundQuery(draft.notFoundQuery ?? "");
    },
  });

  const productsById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const machinesById = useMemo(() => new Map(machines.map((machine) => [machine.id, machine])), [machines]);

  const recommendationGroups = useMemo(() => {
    const groups = new Map<string, RecommendationGroup>();

    recommendations.forEach((row) => {
      const groupKey = `${row.machine_id}:${row.product_id}`;
      const product = productsById.get(row.product_id);
      const machine = machinesById.get(row.machine_id);
      const current = groups.get(groupKey) ?? {
        groupKey,
        machineId: row.machine_id,
        machineName: row.machine_name,
        machineCode: row.machine_code,
        locationName: machine?.location_name ?? null,
        productId: row.product_id,
        productName: row.product_name,
        productCategory: product?.category ?? null,
        recommendationKeys: [],
        rows: [],
        slotsCount: 0,
        currentTotal: 0,
        targetTotal: 0,
        recommendedTotal: 0,
        defaultFinalTakeTotal: 0,
        storageAvailable: unitQuantity(product?.availableQty ?? row.available_storage_qty),
        storageKnown: product?.storageKnown ?? hasKnownStorage(row.available_storage_qty),
        priority: "low",
      };

      current.recommendationKeys.push(row.recommendation_key);
      current.rows.push(row);
      current.currentTotal += unitQuantity(row.current_qty);
      current.targetTotal += recommendationTarget(row);
      current.recommendedTotal += recommendationQuantity(row);
      current.storageAvailable = unitQuantity(product?.availableQty ?? Math.max(current.storageAvailable, unitQuantity(row.available_storage_qty)));
      current.storageKnown = current.storageKnown || product?.storageKnown === true || hasKnownStorage(row.available_storage_qty);
      current.priority = highestPriority(current.priority, row.priority);
      groups.set(groupKey, current);
    });

    return Array.from(groups.values())
      .map((group) => ({
        ...group,
        defaultFinalTakeTotal: defaultRecommendationFinalTake(group.recommendedTotal, unitQuantity(group.storageAvailable), group.storageKnown),
        slotsCount: new Set(group.rows.map((row) => row.machine_slot_id ?? row.slot_code ?? row.recommendation_key)).size,
        rows: [...group.rows].sort((a, b) => String(a.slot_code ?? "").localeCompare(String(b.slot_code ?? ""))),
      }))
      .sort((a, b) => {
        const locationDifference = locationLabel(a.locationName).localeCompare(locationLabel(b.locationName));
        if (locationDifference) return locationDifference;
        const machineDifference = a.machineName.localeCompare(b.machineName);
        if (machineDifference) return machineDifference;
        const productDifference = comparePickupProductRows(
          { productName: a.productName, productCategory: a.productCategory, productBrand: productsById.get(a.productId)?.brand ?? null },
          { productName: b.productName, productCategory: b.productCategory, productBrand: productsById.get(b.productId)?.brand ?? null },
        );
        if (productDifference) return productDifference;
        return priorityScore(b.priority) - priorityScore(a.priority);
      });
  }, [machinesById, productsById, recommendations]);

  const machineFilterOptions = useMemo(() => {
    const seen = new Set<string>();
    return recommendationGroups
      .filter((group) => {
        if (seen.has(group.machineId)) return false;
        seen.add(group.machineId);
        return true;
      })
      .map((group) => ({ id: group.machineId, label: [group.machineName, optionalLocationLabel(group.locationName)].filter(Boolean).join(" - ") }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [recommendationGroups]);
  const machineDiagnosticsById = useMemo(
    () => new Map(diagnostics.machineDiagnostics.map((machine) => [machine.machineId, machine])),
    [diagnostics.machineDiagnostics],
  );
  const staleRecommendationMachineIds = useMemo(
    () => new Set(diagnostics.machineDiagnostics.filter((machine) => machine.reasonCode === "stale_stock_snapshot").map((machine) => machine.machineId)),
    [diagnostics.machineDiagnostics],
  );

  const filteredRecommendationGroups = useMemo(() => {
    const productSearch = deferredRecommendationSearch.trim().toLowerCase();
    return recommendationGroups.filter((group) => {
      if (!showNoRefillNeeded && group.recommendedTotal <= 0) return false;
      if (recommendationMachineFilter && group.machineId !== recommendationMachineFilter) return false;
      if (recommendationPriorityFilter && group.priority !== recommendationPriorityFilter) return false;
      if (productSearch && ![group.productName, group.machineName, group.machineCode].some((value) => value.toLowerCase().includes(productSearch))) return false;
      return true;
    });
  }, [deferredRecommendationSearch, recommendationGroups, recommendationMachineFilter, recommendationPriorityFilter, showNoRefillNeeded]);
  const recommendationEmptyMessage = useMemo(() => {
    if (!recommendationGroups.length) return diagnostics.summaryMessage;
    if (filteredRecommendationGroups.length) return "";
    if (recommendationMachineFilter) {
      const machineDiagnostic = machineDiagnosticsById.get(recommendationMachineFilter);
      if (machineDiagnostic) return machineDiagnostic.reasonMessage;
    }
    if (!showNoRefillNeeded && recommendationGroups.every((group) => group.recommendedTotal <= 0)) {
      return "No recommendations because current stock is already full. Turn on \"Show rows with no refill needed\" to inspect the latest snapshot rows.";
    }
    return "No grouped recommendation rows match the current filters.";
  }, [diagnostics.summaryMessage, filteredRecommendationGroups.length, machineDiagnosticsById, recommendationGroups, recommendationMachineFilter, showNoRefillNeeded]);

  const totalRecommendationPages = Math.max(1, Math.ceil(filteredRecommendationGroups.length / RECOMMENDATION_PAGE_SIZE));
  const visibleRecommendationPage = Math.min(recommendationPage, totalRecommendationPages);
  const pagedRecommendationGroups = filteredRecommendationGroups.slice((visibleRecommendationPage - 1) * RECOMMENDATION_PAGE_SIZE, visibleRecommendationPage * RECOMMENDATION_PAGE_SIZE);
  const mobileRecommendationGroups = useMemo(
    () =>
      groupRouteItemsForDisplay(
        pagedRecommendationGroups.map((group) => ({
          ...group,
          productBrand: productsById.get(group.productId)?.brand ?? null,
          quantity: group.recommendedTotal,
          checked: group.recommendationKeys.every((key) => recommendationKeys.includes(key)),
          sortKey: `${locationLabel(group.locationName)}|${group.machineName}|${group.machineCode}|${group.productName}|${group.groupKey}`,
        })),
      ),
    [pagedRecommendationGroups, productsById, recommendationKeys],
  );

  useEffect(() => {
    if (!error || !scrollErrorIntoView) return;
    const errorElement = saveErrorRef.current;
    if (!errorElement) return;
    const rect = errorElement.getBoundingClientRect();
    const isVisible = rect.top >= 0 && rect.bottom <= window.innerHeight;
    if (!isVisible) errorElement.scrollIntoView({ behavior: "smooth", block: "center" });
    setScrollErrorIntoView(false);
  }, [error, scrollErrorIntoView]);

  const clampRecommendationFinalTake = useCallback((group: RecommendationGroup, value: number) => {
    const safeValue = unitQuantity(value);
    if (!group.storageKnown || unitQuantity(group.storageAvailable) <= 0) return 0;
    return Math.min(safeValue, unitQuantity(group.storageAvailable));
  }, []);

  const finalTakeForGroup = useCallback(
    (group: RecommendationGroup) => clampRecommendationFinalTake(group, finalTakeByRecommendationGroup[group.groupKey] ?? group.defaultFinalTakeTotal),
    [clampRecommendationFinalTake, finalTakeByRecommendationGroup],
  );

  const selectedRecommendationGroups = useMemo(
    () => recommendationGroups.filter((group) => group.recommendationKeys.every((key) => recommendationKeys.includes(key))),
    [recommendationGroups, recommendationKeys],
  );

  // Review the entire proposed route, including any manual extra taken ABOVE the
  // measured XY gap. Updating one quantity invalidates the previous approval.
  const xyReviewPlannedItems = useMemo((): XyEvidencePlan[] => {
    const quantities = new Map<string, XyEvidencePlan>();
    const add = (machineId: string, productId: string, quantity: number) => {
      if (quantity <= 0) return;
      const key = `${machineId}:${productId}`;
      const prior = quantities.get(key);
      quantities.set(key, { machineId, productId, quantity: (prior?.quantity ?? 0) + unitQuantity(quantity) });
    };
    manualStopItems.forEach(item => add(item.machineId, item.productId, item.quantity));
    selectedRecommendationGroups.forEach(group => add(group.machineId, group.productId, finalTakeForGroup(group)));
    return [...quantities.values()].sort((a, b) => (a.machineId + a.productId).localeCompare(b.machineId + b.productId));
  }, [manualStopItems, selectedRecommendationGroups, finalTakeForGroup]);
  const xyReviewFingerprint = useMemo(() => JSON.stringify({
    machines: [...machineIds].sort(),
    items: xyReviewPlannedItems,
  }), [machineIds, xyReviewPlannedItems]);

  const recommendationQtyByProduct = useMemo(() => {
    const quantities = new Map<string, number>();
    selectedRecommendationGroups
      .forEach((group) => {
        const quantity = finalTakeForGroup(group);
        quantities.set(group.productId, (quantities.get(group.productId) ?? 0) + unitQuantity(quantity));
      });
    return quantities;
  }, [selectedRecommendationGroups, finalTakeForGroup]);

  const plannedRouteStock = useMemo(() => {
    const manualQtyByProduct = new Map<string, number>();
    manualStopItems.forEach((item) => {
      const quantity = unitQuantity(item.quantity);
      if (quantity > 0) manualQtyByProduct.set(item.productId, (manualQtyByProduct.get(item.productId) ?? 0) + quantity);
    });
    const productIds = new Set([...Array.from(recommendationQtyByProduct.keys()), ...Array.from(manualQtyByProduct.keys())]);
    return Array.from(productIds)
      .map((productId): PlannedStock => {
        const product = productsById.get(productId);
        const recommendationQty = unitQuantity(recommendationQtyByProduct.get(productId));
        const manualQty = unitQuantity(manualQtyByProduct.get(productId));
        return {
          productId,
          quantity: recommendationQty + manualQty,
          available: unitQuantity(product?.availableQty),
          storageKnown: product?.storageKnown === true,
          recommendationQty,
          manualQty,
        };
      })
      .filter((item) => item.quantity > 0);
  }, [productsById, recommendationQtyByProduct, manualStopItems]);

  const selectedProducts = useMemo(
    () =>
      plannedRouteStock.map((item) => ({
        ...item,
        product: productsById.get(item.productId),
      })),
    [plannedRouteStock, productsById],
  );

  const stockErrorByProduct = useMemo(() => new Map(stockErrors.map((issue) => [issue.product_id, issue])), [stockErrors]);

  const selectedRecommendationSummary = useMemo(() => {
    return selectedRecommendationGroups.reduce(
      (summary, group) => {
        summary.selectedProductsCount += 1;
        summary.totalRecommendedQty += group.recommendedTotal;
        summary.totalFinalTakeQty += finalTakeForGroup(group);
        return summary;
      },
      { selectedProductsCount: 0, totalRecommendedQty: 0, totalFinalTakeQty: 0 },
    );
  }, [selectedRecommendationGroups, finalTakeForGroup]);

  const filteredRecommendationSummary = useMemo(() => {
    const summary = filteredRecommendationGroups.reduce(
      (current, group) => {
        current.locationNames.add(locationLabel(group.locationName));
        current.machineIds.add(group.machineId);
        if (group.recommendedTotal > 0) current.refillGroups += 1;
        const shortage = Math.max(0, group.recommendedTotal - unitQuantity(group.storageAvailable));
        if (shortage > 0) {
          current.shortageGroups += 1;
          current.shortageUnits += shortage;
        }
        return current;
      },
      {
        locationNames: new Set<string>(),
        machineIds: new Set<string>(),
        refillGroups: 0,
        shortageGroups: 0,
        shortageUnits: 0,
      },
    );

    return {
      locationCount: summary.locationNames.size,
      machineCount: summary.machineIds.size,
      refillGroups: summary.refillGroups,
      shortageGroups: summary.shortageGroups,
      shortageUnits: summary.shortageUnits,
    };
  }, [filteredRecommendationGroups]);

  const machinePlanogramRowsByMachine = useMemo(() => {
    const rowsByMachine = new Map<string, MachinePlanogramRow[]>();
    machinePlanogramRows.forEach((row) => {
      const machineId = String(row.machine_id ?? "").trim();
      if (!machineId) return;
      rowsByMachine.set(machineId, [...(rowsByMachine.get(machineId) ?? []), row]);
    });
    return rowsByMachine;
  }, [machinePlanogramRows]);

  const recommendationGroupsByMachine = useMemo(() => {
    const groupsByMachine = new Map<string, RecommendationGroup[]>();
    recommendationGroups.forEach((group) => {
      groupsByMachine.set(group.machineId, [...(groupsByMachine.get(group.machineId) ?? []), group]);
    });
    return groupsByMachine;
  }, [recommendationGroups]);

  const manualItemsByMachine = useMemo(() => {
    const itemsByMachine = new Map<string, ManualStopItem[]>();
    manualStopItems.forEach((item) => {
      itemsByMachine.set(item.machineId, [...(itemsByMachine.get(item.machineId) ?? []), item]);
    });
    return itemsByMachine;
  }, [manualStopItems]);

  const automaticShortagesByMachine = useMemo(() => {
    const shortages = new Map<string, Array<RecommendationGroup & { assignedQty: number; shortageQty: number }>>();
    machineIds.forEach((machineId) => {
      if (staleRecommendationMachineIds.has(machineId)) return;
      (recommendationGroupsByMachine.get(machineId) ?? []).forEach((group) => {
        if (group.recommendedTotal <= 0) return;
        const assignedQty = unitQuantity(
          manualItemsByMachine.get(machineId)?.find((item) => item.productId === group.productId)?.quantity,
        );
        const shortageQty = Math.max(0, group.recommendedTotal - assignedQty);
        if (shortageQty <= 0) return;
        shortages.set(machineId, [...(shortages.get(machineId) ?? []), { ...group, assignedQty, shortageQty }]);
      });
    });
    return shortages;
  }, [machineIds, manualItemsByMachine, recommendationGroupsByMachine, staleRecommendationMachineIds]);

  const manualSectionMachineIds = useMemo(() => {
    return machines
      .map((machine) => machine.id)
      .filter((machineId) => machineIds.includes(machineId));
  }, [machineIds, machines]);

  const selectedManualMachineId = (manualMachineId && machineIds.includes(manualMachineId) ? manualMachineId : "") || manualSectionMachineIds[0] || machineIds[0] || "";
  const selectedManualMachine = selectedManualMachineId ? machinesById.get(selectedManualMachineId) ?? null : null;
  const selectedManualPlanogramRows = useMemo(
    () => (selectedManualMachineId ? (machinePlanogramRowsByMachine.get(selectedManualMachineId) ?? []) : []),
    [machinePlanogramRowsByMachine, selectedManualMachineId],
  );
  const selectedUnmappedXyProductSlots = useMemo(
    () => unmappedXyProductSlots.filter((row) => row.machineId === selectedManualMachineId),
    [unmappedXyProductSlots, selectedManualMachineId],
  );
  const selectedManualRecommendationGroups = useMemo(
    () => (selectedManualMachineId ? (recommendationGroupsByMachine.get(selectedManualMachineId) ?? []) : []),
    [recommendationGroupsByMachine, selectedManualMachineId],
  );
  const selectedManualItems = useMemo(
    () => (selectedManualMachineId ? (manualItemsByMachine.get(selectedManualMachineId) ?? []) : []),
    [manualItemsByMachine, selectedManualMachineId],
  );
  const manualSearchQuery = deferredSearch.trim().toLowerCase();

  const availableStockForProduct = useCallback((productId: string) => {
    const stockIssue = stockErrorByProduct.get(productId);
    return unitQuantity(stockIssue?.available_qty ?? productsById.get(productId)?.availableQty);
  }, [productsById, stockErrorByProduct]);

  const remainingStockForRoute = useCallback((productId: string) => {
    const product = productsById.get(productId);
    if (!product?.storageKnown) return null;
    return remainingRouteStock(
      manualStopItems,
      productId,
      availableStockForProduct(productId),
      recommendationQtyByProduct.get(productId),
    );
  }, [availableStockForProduct, manualStopItems, productsById, recommendationQtyByProduct]);

  const availableStockForMachine = useCallback((productId: string, machineId: string) => {
    const product = productsById.get(productId);
    if (!product?.storageKnown) return null;
    return availableRouteStockForMachine(
      manualStopItems,
      productId,
      machineId,
      availableStockForProduct(productId),
      recommendationQtyByProduct.get(productId),
    );
  }, [availableStockForProduct, manualStopItems, productsById, recommendationQtyByProduct]);

  const focusManualMachine = (machineId: string) => {
    setManualMachineId(machineId);
    setSearch("");
    setBarcode("");
    setNotFoundQuery("");
  };

  const machineScopedProductCandidates = useMemo(() => {
    const candidates = new Map<string, {
      product: ProductPickOption;
      selectedQty: number;
      recommendedQty: number;
      sourceKinds: Set<string>;
      slotCodes: Set<string>;
      lanes: Array<{ slotCode: string; currentQty: number; capacity: number; neededQty: number }>;
    }>();
    const ensureCandidate = (productId: string) => {
      const product = productsById.get(productId);
      if (!product) return null;
      const existing = candidates.get(productId);
      if (existing) return existing;
      const next = {
        product,
        selectedQty: 0,
        recommendedQty: 0,
        sourceKinds: new Set<string>(),
        slotCodes: new Set<string>(),
        lanes: [],
      };
      candidates.set(productId, next);
      return next;
    };

    selectedManualPlanogramRows.forEach((row) => {
      const productId = String(row.product_id ?? "").trim();
      if (!productId) return;
      const candidate = ensureCandidate(productId);
      if (!candidate) return;
      candidate.sourceKinds.add("planogram");
      const slotCode = String(row.slot_code ?? "").trim();
      if (slotCode) candidate.slotCodes.add(slotCode);
    });

    selectedManualRecommendationGroups.forEach((group) => {
      const candidate = ensureCandidate(group.productId);
      if (!candidate) return;
      candidate.sourceKinds.add("recommendation");
      candidate.recommendedQty += group.recommendedTotal;
      group.rows.forEach((row) => {
        const slotCode = String(row.slot_code ?? "").trim();
        if (slotCode) {
          candidate.slotCodes.add(slotCode);
          candidate.lanes.push({
            slotCode,
            currentQty: unitQuantity(row.current_qty),
            capacity: recommendationTarget(row),
            neededQty: recommendationQuantity(row),
          });
        }
      });
    });

    selectedManualItems.forEach((item) => {
      const candidate = ensureCandidate(item.productId);
      if (!candidate) return;
      candidate.sourceKinds.add("selected");
      candidate.selectedQty = item.quantity;
    });

    return Array.from(candidates.values())
      .sort((a, b) => comparePickupProductRows(
        { productName: a.product.name, productCategory: a.product.category, productBrand: a.product.brand },
        { productName: b.product.name, productCategory: b.product.category, productBrand: b.product.brand },
      ));
  }, [productsById, selectedManualItems, selectedManualPlanogramRows, selectedManualRecommendationGroups]);

  const machineScopedCandidateByProductId = useMemo(
    () => new Map(machineScopedProductCandidates.map((candidate) => [candidate.product.id, candidate])),
    [machineScopedProductCandidates],
  );

  // Include every product actually configured in the latest XY planogram,
  // even when the calculated refill is zero. Suggestions still remain zero
  // until there is real space/stock demand, but products never disappear.
  const machineProductsToLoad = useMemo(
    () => machineScopedProductCandidates.filter((candidate) =>
      candidate.recommendedQty > 0 || candidate.selectedQty > 0 || candidate.sourceKinds.has("planogram")),
    [machineScopedProductCandidates],
  );

  const visibleMachineProductCatalog = useMemo(() => {
    if (!manualSearchQuery) return machineProductsToLoad;

    return products
      .filter((product) => productMatchesSearch(product, manualSearchQuery))
      .map((product) => machineScopedCandidateByProductId.get(product.id) ?? {
        product,
        selectedQty: selectedManualItems.find((item) => item.productId === product.id)?.quantity ?? 0,
        recommendedQty: 0,
        sourceKinds: new Set<string>(),
        slotCodes: new Set<string>(),
        lanes: [] as Array<{ slotCode: string; currentQty: number; capacity: number; neededQty: number }>,
      })
      .sort((a, b) => comparePickupProductRows(
        { productName: a.product.name, productCategory: a.product.category, productBrand: a.product.brand },
        { productName: b.product.name, productCategory: b.product.category, productBrand: b.product.brand },
      ));
  }, [machineProductsToLoad, machineScopedCandidateByProductId, manualSearchQuery, products, selectedManualItems]);

  const toggleValue = (values: string[], value: string) => (values.includes(value) ? values.filter((item) => item !== value) : [...values, value]);
  const toggleRecommendationFamily = (groupKey: string, defaultExpanded = false) => {
    setExpandedRecommendationFamilyKeys((current) => ({
      ...current,
      [groupKey]: !(current[groupKey] ?? defaultExpanded),
    }));
  };
  const isRecommendationGroupSelected = (group: RecommendationGroup) => group.recommendationKeys.every((key) => recommendationKeys.includes(key));
  const recommendationGroupSelectable = (group: RecommendationGroup) => (
    group.recommendedTotal > 0
    && group.storageKnown
    && unitQuantity(group.storageAvailable) > 0
  );
  const setRecommendationFinalTake = (group: RecommendationGroup, value: number) => {
    setFinalTakeByRecommendationGroup((current) => ({
      ...current,
      [group.groupKey]: clampRecommendationFinalTake(group, value),
    }));
  };
  const toggleRecommendationGroup = (group: RecommendationGroup) => {
    if (!recommendationGroupSelectable(group)) return;
    const selected = isRecommendationGroupSelected(group);
    if (selected) {
      setFinalTakeByRecommendationGroup((current) => {
        const next = { ...current };
        delete next[group.groupKey];
        return next;
      });
      setRecommendationKeys((current) => current.filter((key) => !group.recommendationKeys.includes(key)));
    } else {
      setFinalTakeByRecommendationGroup((finalTake) => ({
        ...finalTake,
        [group.groupKey]: group.defaultFinalTakeTotal,
      }));
      setRecommendationKeys((current) => Array.from(new Set([...current, ...group.recommendationKeys])));
    }
  };
  const selectRecommendationGroups = (groups: RecommendationGroup[]) => {
    const selectableGroups = groups.filter(recommendationGroupSelectable);
    const keys = selectableGroups.flatMap((group) => group.recommendationKeys);
    setFinalTakeByRecommendationGroup((current) => {
      const next = { ...current };
      selectableGroups.forEach((group) => {
        if (next[group.groupKey] === undefined) next[group.groupKey] = group.defaultFinalTakeTotal;
      });
      return next;
    });
    setRecommendationKeys((current) => Array.from(new Set([...current, ...keys])));
  };
  const clearSelectedRecommendations = () => {
    setRecommendationKeys([]);
    setFinalTakeByRecommendationGroup({});
  };

  const setManualStopQty = (machineId: string, productId: string, quantity: number) => {
    if (!machineId) {
      setError("Choose a machine stop before adding manual refill items.");
      return;
    }

    const safeQuantity = unitQuantity(quantity);
    setManualStopItems((current) => {
      const existingIndex = current.findIndex((item) => item.machineId === machineId && item.productId === productId);
      if (safeQuantity <= 0) {
        return existingIndex < 0 ? current : current.filter((_, index) => index !== existingIndex);
      }
      if (existingIndex < 0) return [...current, { machineId, productId, quantity: safeQuantity }];

      const next = [...current];
      next[existingIndex] = { ...next[existingIndex], quantity: safeQuantity };
      return next;
    });
  };

  const setDesiredManualQty = (machineId: string, productId: string, desiredManual: number) => {
    const product = productsById.get(productId);
    const availableForMachine = availableStockForMachine(productId, machineId);
    if (!product?.storageKnown || availableForMachine === null) {
      setError(tr(locale, "Storage quantity is not verified. Product assignment is locked until the real balance loads.", "كمية المخزون غير مؤكدة. إضافة المنتج مقفلة حتى يتم تحميل الرصيد الحقيقي."));
      setManualStopQty(machineId, productId, 0);
      return;
    }
    const maxTotal = availableForMachine;
    const safeTotal = Math.min(unitQuantity(desiredManual), maxTotal);
    setManualStopQty(machineId, productId, safeTotal);
  };

  const addProductQty = (productId: string, delta: number) => {
    const machineId = selectedManualMachineId;
    if (!machineId) {
      setError("Choose at least one machine stop before adding manual products.");
      return;
    }
    const currentQty = manualStopItems.find((item) => item.machineId === machineId && item.productId === productId)?.quantity ?? 0;
    setDesiredManualQty(machineId, productId, currentQty + delta);
  };

  const handleBarcodeSelect = () => {
    const query = barcode.trim().toLowerCase();
    if (!query) return;

    const product = products.find((item) => (
      String(item.barcode ?? "").toLowerCase() === query
      || String(item.sku ?? "").toLowerCase() === query
    ));
    if (!product) {
      setNotFoundQuery(barcode.trim());
      return;
    }

    setNotFoundQuery("");
    addProductQty(product.id, 1);
    setBarcode("");
  };

  const handleBarcodeKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      handleBarcodeSelect();
    }
  };

  const showMissingProduct = Boolean(notFoundQuery)
    || (Boolean(search.trim()) && selectedManualMachineId !== "" && visibleMachineProductCatalog.length === 0);

  const toggleRouteMachine = (machineId: string) => {
    setSmartPlan(null);
    if (!machineIds.includes(machineId)) {
      const nextMachineIds = [...machineIds, machineId];
      setMachineIds(nextMachineIds);
      focusManualMachine(machineId);
      if (creationMode === "full" && !staleRecommendationMachineIds.has(machineId)) {
        applySuggestedQuantities([machineId], nextMachineIds);
      }
      setError("");
      return;
    }

    const assignedItems = manualItemsByMachine.get(machineId) ?? [];
    if (assignedItems.length && !window.confirm(tr(
      locale,
      `Remove this machine and its ${assignedItems.length} planned products from the route?`,
      `هل تريد إزالة هذا الجهاز ومنتجاته المخططة وعددها ${assignedItems.length} من الجولة؟`,
    ))) return;

    setMachineIds((current) => current.filter((id) => id !== machineId));
    setManualStopItems((current) => current.filter((item) => item.machineId !== machineId));
    if (manualMachineId === machineId) focusManualMachine("");
    setError("");
  };

  const applySuggestedQuantities = (targetMachineIds: string[], allowedMachineIds = machineIds) => {
    setSmartPlan(null);
    const allowedMachineIdSet = new Set(allowedMachineIds);
    const selectedTargets = targetMachineIds.filter((machineId) => allowedMachineIdSet.has(machineId) && !staleRecommendationMachineIds.has(machineId));
    if (!selectedTargets.length) {
      setError(tr(locale, "Import a fresh VMS stock snapshot before using automatic quantities. You can still enter verified quantities manually.", "استورد لقطة مخزون حديثة من VMS قبل استخدام الكميات التلقائية. لا يزال بإمكانك إدخال الكميات التي تم التحقق منها يدويًا."));
      return;
    }

    setManualStopItems((current) => {
      const next = current.filter((item) => allowedMachineIdSet.has(item.machineId));
      const itemIndexByKey = new Map(next.map((item, index) => [`${item.machineId}:${item.productId}`, index]));
      const usedByProduct = new Map<string, number>();
      next.forEach((item) => usedByProduct.set(item.productId, (usedByProduct.get(item.productId) ?? 0) + unitQuantity(item.quantity)));

      selectedTargets.forEach((machineId) => {
        (recommendationGroupsByMachine.get(machineId) ?? [])
          .filter((group) => group.defaultFinalTakeTotal > 0)
          .forEach((group) => {
            const key = `${machineId}:${group.productId}`;
            const existingIndex = itemIndexByKey.get(key);
            const existingQty = existingIndex === undefined ? 0 : unitQuantity(next[existingIndex]?.quantity);
            const desiredQty = unitQuantity(group.defaultFinalTakeTotal);
            const additionalNeeded = Math.max(0, desiredQty - existingQty);
            const product = productsById.get(group.productId);
            const available = unitQuantity(product?.availableQty);
            const remainingAvailable = product?.storageKnown === true
              ? Math.max(0, available - (usedByProduct.get(group.productId) ?? 0))
              : 0;
            const additionalQty = Math.min(additionalNeeded, remainingAvailable);
            if (additionalQty <= 0) return;
            const updatedQty = existingQty + additionalQty;
            if (existingIndex === undefined) {
              itemIndexByKey.set(key, next.length);
              next.push({ machineId, productId: group.productId, quantity: updatedQty });
            } else {
              next[existingIndex] = { ...next[existingIndex], quantity: updatedQty };
            }
            usedByProduct.set(group.productId, (usedByProduct.get(group.productId) ?? 0) + additionalQty);
          });
      });
      return next;
    });
    setError("");
  };

  const showStepError = (message: string, stockIssues: StockValidationIssue[] = []) => {
    setStockErrors(stockIssues);
    setError(message);
    setScrollErrorIntoView(true);
  };

  const continueFromDetails = () => {
    if (!routeDate) return showStepError(tr(locale, "Route date is required.", "تاريخ الجولة مطلوب."));
    if (assignmentMode === "assigned" && !operatorId) return showStepError(tr(locale, "Choose a route performer or leave the route unassigned.", "اختر منفذ الجولة أو اترك الجولة غير مسندة."));
    setError("");
    setBuilderStep("machines");
  };

  const continueFromMachines = () => {
    if (!machineIds.length) return showStepError(tr(locale, "Choose at least one machine stop.", "اختر موقع جهاز واحدًا على الأقل."));
    setError("");
    if (creationMode === "stops_only") setBuilderStep("review");
    else {
      focusManualMachine(manualMachineId && machineIds.includes(manualMachineId) ? manualMachineId : machineIds[0]);
      setBuilderStep("products");
    }
  };

  const generateSmartPlan = async (autoSelect = false) => {
    if (autoSelect && ![tripoliRouteDate(),tripoliRouteDate(new Date(),1)].includes(routeDate)) return showStepError(tr(locale,`Choose ${tripoliRouteDate()} or ${tripoliRouteDate(new Date(),1)} (Tripoli time).`,`اختر ${tripoliRouteDate()} أو ${tripoliRouteDate(new Date(),1)} بتوقيت طرابلس.`));
    if (autoSelect && (machineIds.length || manualStopItems.length) && !window.confirm(tr(locale,"Replace the current draft with the automatic preview?","هل تريد استبدال المسودة الحالية بالمعاينة التلقائية؟"))) return;
    if (!machineIds.length && !autoSelect) return showStepError(tr(locale, "Choose at least one machine before generating a smart plan.", "اختر جهازًا واحدًا على الأقل قبل إنشاء الخطة الذكية."));
    if (creationMode !== "full" && !autoSelect) return showStepError(tr(locale, "Smart planning requires a full route.", "التخطيط الذكي يتطلب جولة كاملة."));

    setSmartPlanning(true);
    setError("");
    setStockErrors([]);

    try {
      const response = await fetch("/api/routes/smart-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          machineIds,
          routeDate,
          autoSelect,
          operatorId: assignmentMode === "assigned" ? operatorId : null,
        }),
      });
      const result = await response.json().catch(() => ({ error: "Could not read the smart plan response." }));
      if (!response.ok) throw new Error(result.error || "Could not generate the smart route plan.");

      const plan = result as SmartPlanResponse;
      const plannedMachines: string[] = autoSelect && Array.isArray(result.autoMachineIds) ? result.autoMachineIds.filter((id:unknown):id is string=>typeof id==="string" && machines.some(m=>m.id===id)) : machineIds;
      if (autoSelect && (!plannedMachines.length || !operators.some(o=>o.id===result.autoOperatorId))) throw new Error("Automatic selection is not available in the current route catalog. Refresh and retry.");
      const safeItems = Array.isArray(plan.manualStopItems)
        ? plan.manualStopItems.filter((item) => plannedMachines.includes(String(item.machineId ?? "")) && unitQuantity(item.quantity) > 0)
        : [];

      if (autoSelect) {
        if (!safeItems.length) throw new Error("No safe refill quantities found.");
        setMachineIds(plannedMachines);
        setOperatorId(result.autoOperatorId);
        setAssignmentMode("assigned");
        setCreationMode("full");
        setManualMachineId(plannedMachines[0]);
      }
      setManualStopItems(safeItems);
      setRecommendationKeys([]);
      setFinalTakeByRecommendationGroup({});
      setAdminOverride(false);
      setSmartPlan(plan);
      if (machineIds.length && !manualMachineId) setManualMachineId(machineIds[0]);
      setBuilderStep("products");
    } catch (err) {
      setSmartPlan(null);
      setScrollErrorIntoView(true);
      setError(err instanceof Error ? err.message : "Could not generate the smart route plan.");
    } finally {
      setSmartPlanning(false);
    }
  };

  const continueFromProducts = () => {
    if (smartPlan && xyReviewedFingerprint !== xyReviewFingerprint) {
      return showStepError(tr(locale,
        "This AI route must be checked against XY missing units, extra quantities, previous plans and unreserved stock before final review.",
        "لازم تراجع الناقص من XY والكميات الإضافية والخطة السابقة والمخزون المتاح قبل اعتماد الجولة الذكية."));
    }
    if (!plannedRouteStock.length) return showStepError(tr(locale, "Add at least one product and quantity for this route.", "أضف منتجًا واحدًا على الأقل وكمية لهذه الجولة."));
    if (plannedRouteStock.some((item) => !item.storageKnown)) return showStepError(tr(locale, "Storage quantities must be verified before products can be assigned. Retry the page, or create a stops-only route.", "يجب التحقق من كميات المخزون قبل إضافة المنتجات. أعد تحميل الصفحة أو أنشئ جولة بالمواقع فقط."));
    const issues = validateStock();
    if (issues.length) return showStepError(stockErrorMessage(issues), issues);
    setError("");
    setStockErrors([]);
    setBuilderStep("review");
  };

  const goBackOneStep = () => {
    setError("");
    if (builderStep === "review") setBuilderStep(creationMode === "full" ? "products" : "machines");
    else if (builderStep === "products") setBuilderStep("machines");
    else if (builderStep === "machines") setBuilderStep("details");
  };

  const validateStock = () => {
    const issues: StockValidationIssue[] = [];

    plannedRouteStock.forEach((item) => {
      const product = productsById.get(item.productId);
      const selectedQty = unitQuantity(item.quantity);
      if (!item.storageKnown) return;
      const availableQty = unitQuantity(item.available);
      const shortageQty = Math.max(0, selectedQty - availableQty);

      if (selectedQty <= 0) return;

      console.info("[routes:new] Stock validation", {
        product_id: item.productId,
        product_name: product?.name ?? item.productId,
        selected_qty: selectedQty,
        available_storage_stock: availableQty,
        calculated_shortage: shortageQty,
        unit: "units",
      });

      if (shortageQty > 0) {
        issues.push({
          product_id: item.productId,
          product_name: product?.name ?? item.productId,
          selected_qty: selectedQty,
          available_qty: availableQty,
          shortage_qty: shortageQty,
        });
      }
    });

    return issues;
  };

  const validate = () => {
    if (smartPlan && xyReviewedFingerprint !== xyReviewFingerprint) return "AI route quantities changed or XY evidence was not reviewed. Return to Products and check XY again before creating the route.";
    if (!routeDate) return "Route date is required.";
    if (assignmentMode === "assigned" && !operatorId) return "Choose a route performer or leave this route unassigned.";
    if (!machineIds.length) return "Choose at least one machine stop for the route plan.";
    if (creationMode === "stops_only") {
      return "";
    }
    if (!plannedRouteStock.length) {
      if (selectedRecommendationGroups.some((group) => group.recommendedTotal > 0)) {
        return "Selected recommendations still need stock, but the current final take is 0. Replenish storage, adjust final take, or use admin override.";
      }
      return "Choose products to take from storage for this route.";
    }
    if (plannedRouteStock.some((item) => !item.storageKnown)) return "Storage quantities must be verified before products can be assigned. Retry the page, or create a stops-only route.";
    const stockIssues = validateStock();
    if (stockIssues.length) return stockErrorMessage(stockIssues);
    return "";
  };

  const recoverSavedRouteRequest = async () => {
    const original = frozenRouteRequestRef.current;
    if (storedRouteRecovery !== "ready" || !original || routeSaveInFlightRef.current || routeSaveCompletedRef.current) return;
    routeSaveInFlightRef.current = true;
    setSaving(true);
    setError("");
    try {
      // Read-only from the user's perspective when the first creation
      // succeeded; the server returns the same UUID through its verified
      // completion receipt. If it never completed, only this exact ID can
      // be inserted, never a separate duplicate route.
      const response = await fetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(original),
      });
      const result = await response.json().catch(() => ({ error: "Could not verify the prior route response." }));
      if (!response.ok || !result.routeId) {
        throw new Error(result.error || "The earlier route could not be verified. Check Routes before starting another.");
      }
      try {
        window.sessionStorage.setItem("snacky-route-created",
          original.creationMode === "stops_only"
            ? "Route stops planned. Add exact product quantities at storage before starting."
            : "Route created successfully.");
        window.sessionStorage.removeItem("snacky:route-create-id:v1");
        window.sessionStorage.removeItem("snacky:route-create-payload:v1");
      } catch { /* A verified database receipt takes precedence over browser storage. */ }
      routeSaveCompletedRef.current = true;
      localDraft.clearDraft();
      frozenRouteRequestRef.current = null;
      routeCreateRequestIdRef.current = "";
      setStoredRouteRecovery("none");
      setUncertainRouteSave(false);
      router.replace(`/routes/${result.routeId}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "The previous route save is still unverified.");
      setScrollErrorIntoView(true);
    } finally {
      routeSaveInFlightRef.current = false;
      if (!routeSaveCompletedRef.current) setSaving(false);
    }
  };

  const discardSavedRouteRequest = () => {
    if (routeSaveInFlightRef.current || routeSaveCompletedRef.current) return;
    if (!window.confirm(tr(locale,
      "Before starting a new route, check the Routes list for the previous save. Only continue if you have confirmed it will not create a duplicate.",
      "قبل إنشاء جولة جديدة، راجع قائمة الجولات وتحقق من الحفظ السابق. تابع فقط بعد التأكد من عدم إنشاء جولة مكررة."))) return;
    try {
      window.sessionStorage.removeItem("snacky:route-create-id:v1");
      window.sessionStorage.removeItem("snacky:route-create-payload:v1");
    } catch { /* Storage could be unavailable; in-memory request is cleared below. */ }
    frozenRouteRequestRef.current = null;
    routeCreateRequestIdRef.current = "";
    setStoredRouteRecovery("none");
    setUncertainRouteSave(false);
    setError("");
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (storedRouteRecovery !== "none") {
      setError(tr(locale,
        "An earlier route save needs review. Use the recovery action above or check Routes before starting a different request.",
        "هناك حفظ سابق لجولة يحتاج للتحقق. استخدم زر استكمال الحفظ بالأعلى أو راجع الجولات قبل بدء طلب مختلف."));
      setScrollErrorIntoView(true);
      return;
    }

    if (builderStep !== "review") {
      if (builderStep === "details") continueFromDetails();
      else if (builderStep === "machines") continueFromMachines();
      else continueFromProducts();
      return;
    }

    // React state updates are asynchronous. This synchronous lock prevents
    // rapid taps/Enter from dispatching a second POST before "saving" paints.
    if (routeSaveInFlightRef.current || routeSaveCompletedRef.current) return;
    setStockErrors([]);
    if (!frozenRouteRequestRef.current) {
      const validationError = validate();
      if (validationError) {
        const localStockIssues = validateStock();
        if (localStockIssues.length) {
          console.warn("[routes:new] Stock validation failed", localStockIssues);
          setStockErrors(localStockIssues);
        }
        setScrollErrorIntoView(true);
        setError(validationError);
        return;
      }
    }
    routeSaveInFlightRef.current = true;
    setSaving(true);
    setError("");

    try {
      const recommendationFinalTakeQty = selectedRecommendationGroups.map((group) => ({
        machineId: group.machineId,
        productId: group.productId,
        finalTakeQty: finalTakeForGroup(group),
      }));
      if (!frozenRouteRequestRef.current) {
        // Preserve the same UUID and immutable payload after a lost response.
        // The server uses this UUID as the route PK, then checks a final receipt
        // before reporting a replay as successful; a second route cannot arise.
        const storageKey = "snacky:route-create-id:v1";
        if (!routeCreateRequestIdRef.current) {
          let storedId = "";
          try { storedId = window.sessionStorage.getItem(storageKey) ?? ""; } catch { /* private browsing */ }
          const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
          routeCreateRequestIdRef.current = validId.test(storedId)
            ? storedId : crypto.randomUUID();
          try { window.sessionStorage.setItem(storageKey, routeCreateRequestIdRef.current); } catch { /* use in-memory UUID */ }
        }
        frozenRouteRequestRef.current = {
          clientRouteId: routeCreateRequestIdRef.current,
          routeDate,
          creationMode,
          assignmentMode,
          operatorId: assignmentMode === "assigned" ? operatorId : "",
          machineIds,
          recommendationKeys: creationMode === "full" ? recommendationKeys : [],
          recommendationFinalTakeQty: creationMode === "full" ? recommendationFinalTakeQty : [],
          manualStopItems: creationMode === "full" ? manualStopItems : [],
          adminOverride: creationMode === "full" ? adminOverride : false,
        };
        try {
          window.sessionStorage.setItem("snacky:route-create-payload:v1", JSON.stringify(frozenRouteRequestRef.current));
        } catch { /* In-memory frozen request remains safe in this tab. */ }
      }
      const response = await fetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(frozenRouteRequestRef.current),
      });
      const result = await response.json().catch(() => ({ error: "Could not read the route creation response." }));

      if (!response.ok || !result.routeId) {
        // A definitive bad-request response means no route was created; allow
        // editing. For ambiguous 409/5xx/network failures, retry EXACTLY the
        // original frozen payload, never a second route-create operation.
        if (response.status === 400) {
          frozenRouteRequestRef.current = null;
          routeCreateRequestIdRef.current = "";
          setUncertainRouteSave(false);
          setStoredRouteRecovery("none");
          try {
            window.sessionStorage.removeItem("snacky:route-create-payload:v1");
            window.sessionStorage.removeItem("snacky:route-create-id:v1");
          } catch { /* Browser storage unavailable. */ }
        } else {
          setUncertainRouteSave(true);
        }
        const serverStockIssues = Array.isArray(result.stockErrors) ? result.stockErrors as StockValidationIssue[] : [];
        if (serverStockIssues.length) {
          console.warn("[routes:new] Server stock validation failed", serverStockIssues);
          setStockErrors(serverStockIssues);
        }
        throw new Error(result.error || "Could not create the route.");
      }

      window.sessionStorage.setItem(
        "snacky-route-created",
        creationMode === "stops_only"
          ? "Route stops planned. Add exact product quantities at storage before starting."
          : "Route created successfully.",
      );
      routeSaveCompletedRef.current = true;
      localDraft.clearDraft();
      frozenRouteRequestRef.current = null;
      routeCreateRequestIdRef.current = "";
      setUncertainRouteSave(false);
      try {
        window.sessionStorage.removeItem("snacky:route-create-id:v1");
        window.sessionStorage.removeItem("snacky:route-create-payload:v1");
      } catch { /* storage unavailable */ }
      router.replace(`/routes/${result.routeId}`);
    } catch (err) {
      setScrollErrorIntoView(true);
      setError(err instanceof Error ? err.message : "Could not create the route.");
      if (frozenRouteRequestRef.current) setUncertainRouteSave(true);
      setSaving(false);
    } finally {
      routeSaveInFlightRef.current = false;
    }
  };

  const sortedManualStopItems = useMemo(
    () => [...manualStopItems].sort((a, b) => {
        const machineDifference = machineLabel(machinesById.get(a.machineId)).localeCompare(machineLabel(machinesById.get(b.machineId)));
      if (machineDifference) return machineDifference;
      return comparePickupProductRows(
        {
          productName: String(productsById.get(a.productId)?.name ?? ""),
          productCategory: productsById.get(a.productId)?.category ?? null,
          productBrand: productsById.get(a.productId)?.brand ?? null,
        },
        {
          productName: String(productsById.get(b.productId)?.name ?? ""),
          productCategory: productsById.get(b.productId)?.category ?? null,
          productBrand: productsById.get(b.productId)?.brand ?? null,
        },
      );
    }),
    [machinesById, manualStopItems, productsById],
  );

  const builderSteps: { id: RouteBuilderStep; label: string; helper: string }[] = [
    { id: "details", label: tr(locale, "1. Details", "1. التفاصيل"), helper: tr(locale, "Date and assignment", "التاريخ والإسناد") },
    { id: "machines", label: tr(locale, "2. Machines", "2. الأجهزة"), helper: tr(locale, "Stops to visit", "المواقع المطلوب زيارتها") },
    ...(creationMode === "full" ? [{ id: "products" as const, label: tr(locale, "3. Products", "3. المنتجات"), helper: tr(locale, "Exact unit quantities", "كميات الوحدات الدقيقة") }] : []),
    { id: "review", label: creationMode === "full" ? tr(locale, "4. Review", "4. المراجعة") : tr(locale, "3. Review", "3. المراجعة"), helper: tr(locale, "Confirm and create", "تأكيد وإنشاء") },
  ];
  const activeBuilderStepIndex = Math.max(0, builderSteps.findIndex((step) => step.id === builderStep));
  const planningWarnings = Array.from(new Set([
    ...(xyRefreshStatus === "warning" ? [xyRefreshMessage] : []),
    ...availabilityWarnings.map((warning) => String(warning ?? "").trim()).filter(Boolean),
  ]));

  return (
    <form onSubmit={handleSubmit} className="space-y-5" dir={locale==="ar"?"rtl":"ltr"} aria-busy={saving}>
      {storedRouteRecovery !== "none" ? (
        <section role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <h2 className="font-semibold">{tr(locale, "Previous route save requires verification", "حفظ جولة سابقة يحتاج إلى تحقق")}</h2>
          <p className="mt-2">{tr(locale,
            "A route may have been created before the page was reloaded. Do not start a new copy until you check the original.",
            "ربما تم إنشاء الجولة قبل إعادة تحميل الصفحة. لا تنشئ نسخة ثانية قبل التأكد من حفظ الجولة الأولى.")}</p>
          {storedRouteRecovery === "id_only" ? <p className="mt-2">
            {tr(locale, "Only the previous request ID could be recovered. Check the Routes list before clearing it.",
              "تم استرجاع رقم الطلب فقط. راجع الجولات قبل إلغاء الطلب السابق.")}
          </p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {storedRouteRecovery === "ready" ? (
              <button type="button" className="btn-primary" onClick={() => void recoverSavedRouteRequest()} disabled={saving}>
                {saving ? tr(locale, "Checking previous save…", "جارٍ التحقق من الحفظ السابق…")
                  : tr(locale, "Resume the SAME saved route", "استكمال نفس الجولة المحفوظة")}
              </button>
            ) : null}
            <Link href="/routes" className="btn-secondary">{tr(locale, "Check existing routes", "راجع الجولات الموجودة")}</Link>
            <button type="button" className="btn-secondary" onClick={discardSavedRouteRequest} disabled={saving}>
              {tr(locale, "Start a different route after checking", "بدء جولة مختلفة بعد التحقق")}
            </button>
          </div>
        </section>
      ) : null}
      {initialPrepared&&smartPlan?<p className="rounded-xl border border-slate-200 p-3 text-sm">{tr(locale,"Automatically prepared from the latest verified data. Review XY evidence and vehicle load before assignment.","جولة مجهزة تلقائياً. راجع بيانات XY وحمولة السيارة قبل الإسناد.")}</p>:null}
      <DraftRestoreBanner pendingDraft={localDraft.pendingDraft} onRestore={localDraft.restoreDraft} onDiscard={localDraft.discardDraft} />
      {!localDraft.pendingDraft ? <DraftSaveStatus status={localDraft.status} /> : null}
      {planningWarnings.length ? (
        <details className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" role="status" open={false}>
          <summary className="cursor-pointer font-semibold">
            {tr(locale, "Route creation is still available", "لا يزال إنشاء الجولة متاحًا")} · {tr(locale, `Planning notice${planningWarnings.length === 1 ? "" : "s"} (${planningWarnings.length})`, `تنبيهات التخطيط (${planningWarnings.length})`)}
          </summary>
          <ul className="mt-2 list-disc space-y-1 ps-5">
            {planningWarnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </details>
      ) : xyRefreshStatus === "refreshing" ? (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-950" role="status" aria-live="polite">
          <span className="font-semibold">{tr(locale, "Refreshing XY", "تحديث XY")}</span>
          <span className="ms-2">{xyRefreshMessage}</span>
        </div>
      ) : null}
      {error ? (
        <div ref={saveErrorRef} className="fixed inset-x-3 bottom-3 z-50 max-h-[60vh] overflow-y-auto rounded-xl border border-rose-200 bg-white p-4 text-sm shadow-2xl md:left-auto md:right-4 md:w-[440px]" role="alert" aria-live="assertive">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-semibold text-rose-800">{tr(locale, "Could not continue", "تعذر المتابعة")}</div>
              <div className="mt-1 whitespace-pre-line text-rose-700">{error}</div>
            </div>
            <button type="button" className="link-secondary shrink-0" onClick={() => setError("")}>{tr(locale, "Dismiss", "إغلاق")}</button>
          </div>
        </div>
      ) : null}

      <nav aria-label={tr(locale, "Route creation progress", "تقدم إنشاء الجولة")} className="surface-card p-2">
        <ol className={`grid grid-cols-2 gap-2 ${builderSteps.length === 4 ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}>
          {builderSteps.map((step, index) => {
            const active = step.id === builderStep;
            const completed = index < activeBuilderStepIndex;
            return (
              <li key={step.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (index <= activeBuilderStepIndex) {
                      setError("");
                      setBuilderStep(step.id);
                    }
                  }}
                  disabled={saving || index > activeBuilderStepIndex}
                  aria-current={active ? "step" : undefined}
                  className={`w-full rounded-xl border px-3 py-3 text-start transition ${active ? "border-[var(--snacky-primary)] bg-emerald-50" : completed ? "border-emerald-200 bg-white" : "border-slate-200 bg-slate-50"} disabled:cursor-default`}
                >
                  <span className={`block text-sm font-semibold ${active || completed ? "text-slate-950" : "text-slate-500"}`}>{step.label}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{completed ? tr(locale, "Complete", "مكتمل") : step.helper}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {builderStep === "details" ? (
      <>
      <FormSection title={tr(locale,"Automatic route preview","معاينة الجولة التلقائية")} description={tr(locale,"Select a date below. Snacky checks the selected service date against site operating days and recorded closures before ranking machines. Schools and universities require a confirmed weekly schedule or dated opening confirmation in the machine policy. It selects worthwhile visits based on predicted product shortages before the next service opportunity and available stock, without a fixed machine count. It selects the default operator and available products. Check vehicle capacity before assigning.","اختر التاريخ أدناه. يتحقق سناكي من مواعيد الفتح والإغلاق في تاريخ الجولة، ويحتاج تأكيد جدول أسبوعي أو فتح بتاريخ محدد للمدارس والجامعات، ثم يختار الزيارات اللازمة حسب النقص المتوقع في المنتجات والمخزون المتوفر دون عدد ثابت للماكينات، ويختار المشغل الافتراضي والمنتجات المتوفرة. تحقق من حمولة السيارة قبل الإسناد.")}>
        <button type="button" className="btn-primary" disabled={saving || smartPlanning || uncertainRouteSave || !fullRouteAvailable || xyRefreshStatus==="refreshing"} onClick={()=>void generateSmartPlan(true)}>{smartPlanning?tr(locale,"Calculating…","جارٍ الحساب…"):tr(locale,"Plan machines and products automatically","خطط الماكينات والمنتجات تلقائيًا")}</button>
      </FormSection>
      <FormSection title="Route overview">
        <div className="grid gap-4 md:grid-cols-2">
          <FormField label="Route date" required>
            <input type="date" value={routeDate} onChange={(event) => setRouteDate(event.target.value)} className="field-input" required disabled={saving || smartPlanning} />
          </FormField>
          <FormField label="Assignment">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className={`rounded-lg border p-3 text-sm ${assignmentMode === "unassigned" ? "border-[var(--snacky-primary)] bg-emerald-50 text-slate-950" : "border-slate-200 bg-white text-slate-700"}`}>
                <input
                  type="radio"
                  name="assignment_mode"
                  value="unassigned"
                  checked={assignmentMode === "unassigned"}
                  onChange={() => {
                    setAssignmentMode("unassigned");
                    setOperatorId("");
                  }}
                  className="mr-2"
                  disabled={saving}
                />
                Leave unassigned
              </label>
              <label className={`rounded-lg border p-3 text-sm ${assignmentMode === "assigned" ? "border-[var(--snacky-primary)] bg-emerald-50 text-slate-950" : "border-slate-200 bg-white text-slate-700"}`}>
                <input
                  type="radio"
                  name="assignment_mode"
                  value="assigned"
                  checked={assignmentMode === "assigned"}
                  onChange={() => setAssignmentMode("assigned")}
                  className="mr-2"
                  disabled={saving}
                />
                Assign now
              </label>
            </div>
          </FormField>
          {assignmentMode === "assigned" ? (
            <FormField label="Route performer" required>
              <select value={operatorId} onChange={(event) => setOperatorId(event.target.value)} className="field-input" required disabled={saving}>
                <option value="">{tr(locale, "Select performer", "اختر المنفذ")}</option>
                {operators.map((operator) => (
                  <option key={operator.id} value={operator.id}>
                    {operator.full_name}{operator.role ? ` (${operator.role})` : ""}
                  </option>
                ))}
              </select>
            </FormField>
          ) : (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 md:col-span-2">
              {tr(locale, "This route will be available for an owner, admin, supervisor, or operator to claim when they start it.", "ستكون هذه الجولة متاحة للمالك أو المدير أو المشرف أو المشغل ليستلمها عند البدء.")}
            </div>
          )}
        </div>
      </FormSection>

      <FormSection
        title={tr(locale, "How do you want to create this route?", "كيف تريد إنشاء هذه الجولة؟")}
        description={tr(locale, "Plan only the machine stops now, or build the complete product list immediately.", "خطط مواقع الأجهزة فقط الآن، أو أنشئ قائمة المنتجات الكاملة فورًا.")}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <label className={`rounded-2xl border p-4 text-sm transition ${creationMode === "stops_only" ? "border-[var(--snacky-primary)] bg-emerald-50 text-slate-950" : "border-slate-200 bg-white text-slate-700"}`}>
            <input type="radio" name="creation_mode" value="stops_only" checked={creationMode === "stops_only"} onChange={() => setCreationMode("stops_only")} className="mr-2" disabled={saving} />
            <span className="font-semibold">{tr(locale, "Plan machine stops only", "تخطيط مواقع الأجهزة فقط")}</span>
            <span className="mt-1 block text-xs text-slate-500">{tr(locale, "Tell the operator which machines are planned. Add exact products and quantities later when you reach storage.", "أخبر المشغل بالأجهزة المخططة، ثم أضف المنتجات والكميات الدقيقة لاحقًا عند الوصول إلى المخزن.")}</span>
          </label>
          <label className={`rounded-2xl border p-4 text-sm transition ${creationMode === "full" ? "border-[var(--snacky-primary)] bg-emerald-50 text-slate-950" : "border-slate-200 bg-white text-slate-700"}`}>
            <input type="radio" name="creation_mode" value="full" checked={creationMode === "full"} onChange={() => setCreationMode("full")} className="mr-2" disabled={saving || !fullRouteAvailable} />
            <span className="font-semibold">{tr(locale, "Build full route now", "إنشاء الجولة الكاملة الآن")}</span>
            <span className="mt-1 block text-xs text-slate-500">{fullRouteAvailable
              ? tr(locale, "Choose products and exact quantities before saving the route.", "اختر المنتجات والكميات الدقيقة قبل حفظ الجولة.")
              : tr(locale, "Temporarily unavailable because the product catalog did not load. Create stops now and add products later.", "غير متاح مؤقتًا لأن دليل المنتجات لم يتم تحميله. أنشئ المواقع الآن وأضف المنتجات لاحقًا.")}</span>
          </label>
        </div>
      </FormSection>

      {creationMode === "stops_only" ? (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950">
          <div className="font-semibold">{tr(locale, "Products will be prepared at storage", "سيتم تجهيز المنتجات في المخزن")}</div>
          <p className="mt-1 leading-6">{tr(locale, "The operator can see the assigned machine stops immediately. Snacky OS will keep Start Route locked until the exact product quantities are saved from the route page.", "يمكن للمشغل رؤية مواقع الأجهزة المسندة فورًا. سيبقي Snacky OS زر بدء الجولة مقفلاً حتى يتم حفظ كميات المنتجات الدقيقة من صفحة الجولة.")}</p>
        </div>
      ) : null}
      </>
      ) : null}

      {builderStep === "products" && creationMode === "full" ? (
      <div>
      <FormSection title={tr(locale, "Review XY refill calculation", "راجع حساب تعبئة XY")}>
        <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950">
          <div className="font-semibold">{tr(locale, "Calculation only — nothing has been assigned or reserved yet", "هذه حسابات فقط — لم يتم إسناد أو حجز أي مخزون بعد")}</div>
          <p className="mt-1 leading-6">{tr(locale, "Snacky calculated what the selected machines need from the latest XY quantities and verified storage availability. Review or edit every quantity here. The route and storage reservation are created only after your final confirmation.", "حسب Snacky احتياج الأجهزة المحددة من أحدث كميات XY والمخزون المؤكد. راجع أو عدّل كل كمية هنا. لا يتم إنشاء الجولة أو حجز المخزون إلا بعد تأكيدك النهائي.")}</p>
        </div>
        {smartPlan ? (
          <div className="rounded-xl border border-violet-200 bg-violet-50 p-4 text-sm text-violet-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold">{tr(locale, "Smart route draft — review before creating", "مسودة الجولة الذكية — راجعها قبل الإنشاء")}</div>
              <span className="rounded-full bg-white px-2 py-1 text-xs font-semibold">
                {smartPlan.plannerMode === "ai" ? tr(locale, "AI reasoning", "استدلال بالذكاء الاصطناعي") : tr(locale, "Safe fallback", "خطة احتياطية آمنة")}
              </span>
            </div>
            <p className="mt-1 leading-6">{smartPlan.summary}</p>
            <div className="mt-2 inline-flex rounded-full border border-violet-200 bg-white px-2.5 py-1 text-xs font-semibold text-violet-900">
              {tr(locale, "No-empty-lane policy: AI may repeat strong sellers across lanes", "سياسة عدم ترك فتحات فارغة: يمكن للذكاء الاصطناعي تكرار المنتجات القوية في أكثر من فتحة")}
            </div>
            <p className="mt-1 text-xs text-violet-800">
              {tr(
                locale,
                smartPlan.demandSource === "xy_live_sales_plus_stock_depletion"
                  ? "Uses verified unreserved storage, current XY lanes, real recent sales, stock-depletion demand, fit rules, location rules and past route fills. Nothing is reserved until you create the route."
                  : "Uses verified unreserved storage, current XY lanes, stock-depletion demand, fit rules, location rules and past route fills. Nothing is reserved until you create the route.",
                smartPlan.demandSource === "xy_live_sales_plus_stock_depletion"
                  ? "تستخدم المخزون المؤكد غير المحجوز، وفتحات XY الحالية، والمبيعات الحديثة الفعلية، وحركة المخزون، وقواعد الملاءمة والموقع، وتاريخ التعبئة. لا يتم حجز أي مخزون حتى تنشئ الجولة."
                  : "تستخدم المخزون المؤكد غير المحجوز، وفتحات XY الحالية، وحركة المخزون، وقواعد الملاءمة والموقع، وتاريخ التعبئة. لا يتم حجز أي مخزون حتى تنشئ الجولة.",
              )}
            </p>
            {smartPlan.autoDemandRisk?.length ? (
              <details open className="mt-3 rounded-xl border border-slate-200 bg-white p-3 text-slate-900">
                <summary className="cursor-pointer font-semibold">{tr(locale,"Why these machines?","لماذا هذه الماكينات؟")}</summary>
                <p className="mt-1 text-xs text-slate-600">{tr(locale,"Historical demand estimate, adjusted for comparable flavors. Protected gross profit is based on the proposed pickup, not guaranteed revenue or net profit after travel. Figures describe the original preview, not subsequent manual edits.","تقدير للطلب التاريخي مع مراعاة النكهات البديلة. الربح المتوقع حمايته يعتمد على التحميل المقترح وليس إيراداً مضموناً أو صافي ربح بعد النقل. الأرقام تخص المعاينة الأصلية قبل التعديلات اليدوية.")}</p>
                {[...smartPlan.autoDemandRisk].sort((a,b)=>Number(b.selected)-Number(a.selected)||(b.estimatedNetProfitAtRisk??-1)-(a.estimatedNetProfitAtRisk??-1)).map(m=><div key={m.machineId} className="mt-2 border-t border-slate-200 pt-2 text-xs">
                  <div className="flex flex-wrap justify-between gap-1 font-semibold"><span>{m.name}</span><span>{m.selected?tr(locale,"Refill","تعبئة"):tr(locale,"Deferred / review","تأجيل / مراجعة")}</span></div>
                  <div>{tr(locale,"Stock","المخزون")}: {m.stockPercent===null?"—":m.stockPercent.toFixed(1)+"%"} · {tr(locale,"Forecast risk","الربح المعرض للفقد")}: {m.estimatedNetProfitAtRisk===null?"—":m.estimatedNetProfitAtRisk.toFixed(2)+" LYD"}{m.selected?" · "+tr(locale,"Pickup","التحميل")+": "+m.pickupUnits+" · "+tr(locale,"Protected","المتوقع حمايته")+": "+(m.protectedProfit===null?"—":m.protectedProfit.toFixed(2)+" LYD"):""}</div>
                  <div className="text-slate-600">{m.reason}</div>
                </div>)}
              </details>
            ):null}
            {smartPlan.substitutions.length ? (
              <div className="mt-3 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-violet-700">{tr(locale, "Suggested substitutions", "البدائل المقترحة")}</div>
                {smartPlan.substitutions.map((item) => (
                  <div key={`${item.machineId}:${item.slotCode}:${item.toProductId}`} className="rounded-lg border border-violet-100 bg-white px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-medium text-slate-950">
                        {tr(locale, `Slot ${item.slotCode}: ${item.fromProductName} → ${item.toProductName} × ${item.quantity}`, `الفتحة ${item.slotCode}: ${item.fromProductName} ← ${item.toProductName} × ${item.quantity}`)}
                      </div>
                      {item.transitionMode === "replace_now" ? (
                        <span className="rounded-full bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-900">
                          {tr(locale, "Change before empty", "تغيير قبل النفاد")}
                        </span>
                      ) : null}
                    </div>
                    {item.transitionMode === "replace_now" ? (
                      <div className="mt-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-900">
                        {tr(
                          locale,
                          `Remove and return ${item.returnCurrentQty ?? 0} old units first · transition floor ${item.transitionFloorQty ?? 0} · projected next-service stock ${item.projectedQtyAtNextService ?? 0}`,
                          `أزل وأعد ${item.returnCurrentQty ?? 0} وحدات قديمة أولاً · حد التغيير ${item.transitionFloorQty ?? 0} · المخزون المتوقع عند الزيارة القادمة ${item.projectedQtyAtNextService ?? 0}`,
                        )}
                      </div>
                    ) : null}
                    <div className="mt-0.5 text-xs text-slate-600">{item.reason}</div>
                  </div>
                ))}
              </div>
            ) : null}
            {smartPlan.assortmentOpportunities?.length ? (
              <div className="mt-3 space-y-2 rounded-xl border border-emerald-200 bg-white p-3">
                <div className="font-semibold text-emerald-900">{tr(locale,"Available products missing from this machine","منتجات متوفرة غير موجودة في الماكينة")}</div>
                <p className="text-xs text-slate-600">{tr(locale,"Lane-fit history and warehouse stock identify these opportunities. Only changes listed in the actual substitutions above are included in the draft. Other suggestions require review; quantities are not reserved.","هذه فرص مبنية على تاريخ ملاءمة الفتحات والمخزون. التغييرات المدرجة في البدائل أعلاه فقط ضمن المسودة. باقي المقترحات تحتاج مراجعة والكميات غير محجوزة.")}</p>
                {smartPlan.assortmentOpportunities.map(item=><div key={`${item.machineId}:${item.slotCode}`} className="border-t border-slate-200 pt-2 text-xs text-slate-700">
                  <div className="font-semibold">{item.machineName} · {tr(locale,"Slot","الفتحة")} {item.slotCode}: {item.fromProductName} → {item.toProductName}</div>
                  <div>{item.mode==="owner_review"?tr(locale,"Owner review only","مراجعة المالك فقط"):tr(locale,"Empty-lane opportunity","فرصة فتحة فارغة")} · {tr(locale,"Up to","حتى")} {item.quantity} · {tr(locale,"Current units","الكمية الحالية")}: {item.currentQty}</div>
                  <div>{item.reason}</div>
                </div>)}
              </div>
            ) : null}
            {smartPlan.merchandisingReview?.length ? (
              <div className="mt-3 space-y-2 rounded-xl border border-blue-200 bg-white p-3">
                <div className="font-semibold text-blue-950">{tr(locale,"Product mix review","مراجعة تشكيلة المنتجات")}</div>
                <p className="text-xs text-slate-600">{tr(locale,"Suggestions only — not included in pickup or machine changes. Historical sales and profit are estimates, not measured per-lane performance.","مقترحات فقط — غير مدرجة في التحميل أو تغييرات الماكينة. المبيعات والأرباح التاريخية تقديرية وليست قياساً لكل فتحة.")}</p>
                {smartPlan.merchandisingReview.map(item=><div key={`${item.machineId}:${item.slotCode}`} className="border-t border-slate-200 pt-2 text-xs text-slate-700">
                  <div className="font-semibold">{item.machineName} · {tr(locale,"Slot","الفتحة")} {item.slotCode}: {item.fromProductName} → {item.toProductName}</div>
                  <div>{item.kind==="expand_seller"?tr(locale,"Consider an extra lane","اقتراح فتحة إضافية"):tr(locale,"Consider returning product","اقتراح إعادة المنتج")} · {tr(locale,"Full lane","فتحة كاملة")}: {item.laneCapacity} · {tr(locale,"Current units","الكمية الحالية")}: {item.currentQty}</div>
                  <div>{tr(locale,"Forecast target","الطلب المتوقع")}: {item.forecastTarget} · {tr(locale,"Actual product capacity","سعة المنتج الفعلية")}: {item.currentProductCapacity} → {item.proposedProductCapacity}</div>
                  <div>{item.reason}</div>
                </div>)}
              </div>
            ) : null}
            {smartPlan.warnings.length ? (
              <details className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
                <summary className="cursor-pointer text-xs font-semibold">{tr(locale, `Planning warnings (${smartPlan.warnings.length})`, `تنبيهات التخطيط (${smartPlan.warnings.length})`)}</summary>
                <ul className="mt-2 list-disc space-y-1 ps-5 text-xs">
                  {smartPlan.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
        {machineIds.length ? (
          <div className="space-y-2">
            <XyRefillReview
              machineIds={machineIds}
              plannedItems={xyReviewPlannedItems}
              fingerprint={xyReviewFingerprint}
              smartPlanRequired={Boolean(smartPlan)}
              approvedFingerprint={xyReviewedFingerprint}
              onApprove={setXyReviewedFingerprint}
              onUsePrior={(machineId, productId, qty) => {
                const groupKeys = new Set(selectedRecommendationGroups.filter(g => g.machineId === machineId && g.productId === productId)
                  .flatMap(g => g.recommendationKeys));
                if (groupKeys.size) setRecommendationKeys(current => current.filter(k => !groupKeys.has(k)));
                setDesiredManualQty(machineId, productId, qty);
                setXyReviewedFingerprint(null);
              }}
              disabled={saving}
            />
            {smartPlan ? <button type="button" className="btn-secondary text-xs" onClick={() => {
              setSmartPlan(null);setXyReviewedFingerprint(null);
            }} disabled={saving}>{tr(locale, "Use manual planning instead (keeps your edited quantities)", "العودة للتخطيط اليدوي (مع الاحتفاظ بكمياتك المعدلة)")}</button> : null}
          </div>
        ) : null}
        <p className="text-sm text-slate-500">{tr(locale, "Review one selected machine at a time. Suggested quantities are already applied when fresh XY data is available, and you can edit them before creating the route.", "راجع جهازًا واحدًا في كل مرة. يتم تطبيق الكميات المقترحة تلقائيًا عندما تكون بيانات XY حديثة، ويمكنك تعديلها قبل إنشاء الجولة.")}</p>

        {!products.length ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
            {tr(locale, "No products are available. Add active products before creating a route pick list.", "لا توجد منتجات متاحة. أضف منتجات نشطة قبل إنشاء قائمة تحميل للجولة.")}
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid gap-3 lg:grid-cols-[1fr_280px]">
              <FormField label={tr(locale, "Focus a selected machine", "ركز على جهاز مختار")} required>
                <select
                  value={selectedManualMachineId}
                  onChange={(event) => focusManualMachine(event.target.value)}
                  className="field-input"
                  disabled={saving}
                >
                  <option value="">{tr(locale, "Choose a selected machine", "اختر جهازًا محددًا")}</option>
                  {machines.filter((machine) => machineIds.includes(machine.id)).map((machine) => (
                    <option key={machine.id} value={machine.id}>{machineLabel(machine)}</option>
                  ))}
                </select>
              </FormField>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                {tr(locale, "Manual stop sections:", "أقسام المواقع اليدوية:")} <span className="font-semibold text-slate-900">{manualSectionMachineIds.length}</span>
                <div className="mt-1 text-xs text-slate-500">
                  {tr(locale, "Each machine stop keeps its own product picker so Snacky OS does not mix products across machines.", "كل موقع جهاز يحتفظ بقائمة منتجاته الخاصة حتى لا يخلط Snacky OS المنتجات بين الأجهزة.")}
                </div>
              </div>
            </div>

            {manualSectionMachineIds.length ? (
              <div className="flex flex-wrap gap-2">
                {manualSectionMachineIds.map((machineId) => {
                  const machine = machinesById.get(machineId);
                  if (!machine) return null;
                  const selected = machineId === selectedManualMachineId;
                  const machineManualItems = manualItemsByMachine.get(machineId) ?? [];
                  const assignedProductIds = new Set(machineManualItems.filter((item) => unitQuantity(item.quantity) > 0).map((item) => item.productId));
                  const requiredRefillGroups = (recommendationGroupsByMachine.get(machineId) ?? []).filter((group) => group.recommendedTotal > 0);
                  const assignedRequiredCount = requiredRefillGroups.filter((group) => assignedProductIds.has(group.productId)).length;
                  const unresolvedRequiredCount = Math.max(0, requiredRefillGroups.length - assignedRequiredCount);
                  return (
                    <button
                      key={machineId}
                      type="button"
                      onClick={() => focusManualMachine(machineId)}
                      className={`rounded-xl border px-3 py-2 text-left text-sm transition ${selected ? "border-[var(--snacky-primary)] bg-emerald-50 text-slate-950" : unresolvedRequiredCount > 0 ? "border-amber-300 bg-amber-50 text-slate-800 hover:border-amber-400" : "border-slate-200 bg-white text-slate-700 hover:border-slate-400"}`}
                    >
                      <div className="font-medium">{machineLabel(machine)}</div>
                      <div className="mt-0.5 text-xs text-slate-500">{machine.machine_code}</div>
                      {requiredRefillGroups.length ? (
                        <div className={`mt-1 text-xs font-semibold ${unresolvedRequiredCount > 0 ? "text-amber-800" : "text-emerald-700"}`}>
                          {tr(
                            locale,
                            `${assignedRequiredCount}/${requiredRefillGroups.length} refill products assigned${unresolvedRequiredCount > 0 ? ` · ${unresolvedRequiredCount} missing` : " · ready"}`,
                            `تم تحديد ${assignedRequiredCount}/${requiredRefillGroups.length} من منتجات التعبئة${unresolvedRequiredCount > 0 ? ` · ${unresolvedRequiredCount} غير محدد` : " · جاهز"}`,
                          )}
                        </div>
                      ) : (
                        <div className="mt-1 text-xs text-slate-500">{tr(locale, `${machineManualItems.length} products assigned · no automatic refill pending`, `تم تحديد ${machineManualItems.length} منتجات · لا توجد تعبئة تلقائية معلقة`)}</div>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
                Choose a machine stop to load its manual picker. The product list will stay scoped to that machine only.
              </div>
            )}

            {selectedManualMachine ? (
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Machine stop", "موقع الجهاز")}</div>
                    <div className="mt-1 text-lg font-semibold text-slate-900">{machineLabel(selectedManualMachine)}</div>
                    <div className="text-sm text-slate-500">{machineMetaLabel(selectedManualMachine)}</div>
                    {selectedManualRecommendationGroups.some((group) => group.defaultFinalTakeTotal > 0) ? (
                      <button type="button" className="btn-secondary mt-3" onClick={() => applySuggestedQuantities([selectedManualMachineId])} disabled={saving || staleRecommendationMachineIds.has(selectedManualMachineId)}>
                        {tr(locale, "Use suggested quantities", "استخدام الكميات المقترحة")}
                      </button>
                    ) : null}
                    {staleRecommendationMachineIds.has(selectedManualMachineId) ? (
                      <p className="mt-3 max-w-xl text-xs font-medium text-amber-700">{tr(locale, "Automatic quantities are paused because this machine's stock snapshot is more than 72 hours old. Import fresh VMS stock or enter verified quantities manually.", "تم إيقاف الكميات التلقائية لأن لقطة مخزون هذا الجهاز أقدم من 72 ساعة. استورد مخزون VMS حديثًا أو أدخل الكميات التي تم التحقق منها يدويًا.")}</p>
                    ) : null}
                  </div>
                  <div className="grid gap-2 text-sm text-slate-600 sm:grid-cols-3">
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="text-xs uppercase tracking-wide text-slate-500">{tr(locale, "Planogram products", "منتجات المخطط")}</div>
                      <div className="font-semibold text-slate-900">{selectedManualPlanogramRows.filter((row) => row.product_id).length}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="text-xs uppercase tracking-wide text-slate-500">{tr(locale, "Recommended products", "المنتجات الموصى بها")}</div>
                      <div className="font-semibold text-slate-900">{selectedManualRecommendationGroups.length}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="text-xs uppercase tracking-wide text-slate-500">{tr(locale, "Manual products", "المنتجات اليدوية")}</div>
                      <div className="font-semibold text-slate-900">{selectedManualItems.length}</div>
                    </div>
                  </div>
                </div>

                {refillCoverageReviews.filter(review=>review.machineId===selectedManualMachineId).map(review=>{
                  const assigned=unitQuantity(manualStopItems.find(item=>item.machineId===review.machineId&&item.productId===review.productId)?.quantity);
                  const available=availableStockForMachine(review.productId,review.machineId);
                  return <div key={review.productId} className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                    <div className="font-bold">{tr(locale,"Water — verify carrying quantity","المياه — تحقق من كمية التحميل")}</div>
                    <p>{tr(locale,`XY shows ${review.laneCount} water lanes, capacity ${review.capacity}, stock ${review.stock}, and space for ${review.xyNeed} bottles. ${review.aboveCapacityVisits} of ${review.visits} recent pickups exceeded that capacity. XY may not describe the full physical water arrangement.`,`يعرض XY عدد ${review.laneCount} خانات مياه، السعة ${review.capacity}، المخزون ${review.stock}، والمساحة المتاحة ${review.xyNeed}. تجاوزت ${review.aboveCapacityVisits} من ${review.visits} عمليات تحميل سابقة هذه السعة. قد لا يعكس XY ترتيب المياه الفعلي بالكامل.`)}</p>
                    <div className="grid grid-cols-2 gap-2"><div>{tr(locale,"XY refill need","احتياج XY")}: <strong>{review.xyNeed}</strong></div><div>{tr(locale,"Last pickup","آخر تحميل")}: <strong>{review.latestPickup}</strong> ({review.latestDate})</div><div>{tr(locale,"Typical pickup (median)","وسيط التحميل")}: <strong>{review.medianPickup}</strong></div><div>{tr(locale,"Currently assigned","المحدد حالياً")}: <strong>{assigned}</strong></div></div>
                    <p className="text-xs">{tr(locale,"Historical pickups are not verified refill quantities. Confirm the physical layout and set the total to carry. Extra bottles must be accounted for separately; do not force them into XY lanes.","التحميل السابق ليس إثباتاً للتعبئة. تحقق من ترتيب الجهاز وحدد إجمالي التحميل. احسب المياه الزائدة بشكل منفصل ولا تضفها لخانات XY بالقوة.")}</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn-secondary" disabled={saving||available===null||review.latestPickup>(available??0)} onClick={()=>{setSmartPlan(null);setDesiredManualQty(review.machineId,review.productId,review.latestPickup)}}>{tr(locale,`Use last pickup: ${review.latestPickup}`,`استخدم آخر تحميل: ${review.latestPickup}`)}</button>
                      <button type="button" className="btn-secondary" disabled={saving||available===null||review.medianPickup>(available??0)} onClick={()=>{setSmartPlan(null);setDesiredManualQty(review.machineId,review.productId,review.medianPickup)}}>{tr(locale,`Use typical pickup: ${review.medianPickup}`,`استخدم التحميل المعتاد: ${review.medianPickup}`)}</button>
                    </div>
                  </div>;
                })}
                {(automaticShortagesByMachine.get(selectedManualMachineId) ?? []).length ? (
                  <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                    <div>
                      <div className="font-semibold">{tr(locale, "Storage shortage — choose what to do", "نقص في المخزون — اختر الإجراء")}</div>
                      <p className="mt-1 text-xs">{tr(locale, "Snacky OS used every verified available unit it could. Keep the partial amount, set the original product to 0, or set it to 0 and choose another storage product below.", "استخدم Snacky OS كل الوحدات المؤكدة المتاحة. احتفظ بالكمية الجزئية، أو اجعل المنتج الأصلي 0، أو اجعله 0 واختر منتجًا آخر من المخزن أدناه.")}</p>
                    </div>
                    {(automaticShortagesByMachine.get(selectedManualMachineId) ?? []).map((shortage) => (
                      <div key={shortage.groupKey} className="rounded-lg border border-amber-200 bg-white p-3">
                        <div className="font-semibold text-slate-950">{shortage.productName}</div>
                        <div className="mt-1 text-xs text-slate-600">
                          {tr(locale, `XY needs ${shortage.recommendedTotal} · assigned ${shortage.assignedQty} · short ${shortage.shortageQty}`, `XY يحتاج ${shortage.recommendedTotal} · المحدد ${shortage.assignedQty} · النقص ${shortage.shortageQty}`)}
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {shortage.assignedQty > 0 ? <span className="rounded-lg bg-emerald-100 px-3 py-2 text-xs font-semibold text-emerald-900">{tr(locale, `Keep ${shortage.assignedQty}`, `الاحتفاظ بـ ${shortage.assignedQty}`)}</span> : null}
                          <button type="button" className="btn-secondary text-xs" onClick={() => setManualStopQty(selectedManualMachineId, shortage.productId, 0)} disabled={saving}>
                            {tr(locale, "Make original 0", "جعل الأصلي 0")}
                          </button>
                          <button type="button" className="btn-secondary text-xs" onClick={() => {
                            setManualStopQty(selectedManualMachineId, shortage.productId, 0);
                            focusManualMachine(selectedManualMachineId);
                            setError(tr(locale, `Choose a replacement for ${shortage.productName} from the storage products below.`, `اختر بديلًا لـ ${shortage.productName} من منتجات المخزن أدناه.`));
                          }} disabled={saving}>
                            {tr(locale, "Swap from storage", "استبدال من المخزن")}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="grid gap-3 lg:grid-cols-[1fr_280px]">
                  <FormField label={`Search ${machineLabel(selectedManualMachine)} products`}>
                    <input
                      value={search}
                      onChange={(event) => {
                        setSearch(event.target.value);
                        setNotFoundQuery("");
                      }}
                      placeholder={tr(locale, "Search name, SKU, barcode, category, or brand", "ابحث بالاسم أو SKU أو الباركود أو الفئة أو العلامة")}
                      className="field-input"
                      disabled={saving}
                    />
                  </FormField>
                  <FormField label={`${tr(locale, "Barcode / SKU scan for", "مسح الباركود / SKU لـ")} ${machineLabel(selectedManualMachine)}`}>
                    <div className="flex gap-2">
                      <input value={barcode} onChange={(event) => setBarcode(event.target.value)} onKeyDown={handleBarcodeKey} placeholder={tr(locale, "Scan or type barcode", "امسح أو اكتب الباركود")} className="field-input" disabled={saving} />
                      <button type="button" onClick={handleBarcodeSelect} className="btn-secondary" disabled={saving}>
                        Add
                      </button>
                    </div>
                  </FormField>
                </div>

                {showMissingProduct ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    <div className="font-semibold">{tr(locale, "Product not found for this machine picker", "لم يتم العثور على المنتج لهذا المحدد")}</div>
                    <p className="mt-1">{tr(locale, "Check the barcode, SKU, or product name before adding it to master data.", "تحقق من الباركود أو SKU أو اسم المنتج قبل إضافته إلى البيانات الأساسية.")}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Link className="btn-secondary" href="/products/new">
                        {tr(locale, "Add product", "إضافة منتج")}
                      </Link>
                      <Link className="btn-secondary" href={`/issues?missing_product=${encodeURIComponent(notFoundQuery || search.trim())}`}>
                        {tr(locale, "Report missing product", "الإبلاغ عن منتج مفقود")}
                      </Link>
                    </div>
                  </div>
                ) : null}

                {selectedUnmappedXyProductSlots.length ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                    <p className="font-semibold">{tr(locale,
                      "XY products awaiting a Snacky catalog match",
                      "منتجات XY التي تحتاج ربطاً بكتالوج سناكي")}</p>
                    <p className="mt-1 text-xs">{tr(locale,
                      "These products are assigned in the machine, not empty. A confirmed product mapping is required before Snacky can recommend stock for them.",
                      "هذه المنتجات معيّنة في الجهاز وليست خانات فارغة. يلزم تأكيد ربط المنتج قبل أن يقترح سناكي كمية تعبئة لها.")}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {selectedUnmappedXyProductSlots.map((row) => (
                        <span key={row.slotCode} className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-xs">
                          {row.slotCode} · {row.xyProductName}
                          {row.currentQty !== null && row.capacity !== null
                            ? ` · ${row.currentQty}/${row.capacity}` : ""}
                        </span>
                      ))}
                    </div>
                    <Link href="/vms-mappings" className="mt-2 inline-flex text-xs font-semibold text-amber-900 underline underline-offset-2">
                      {tr(locale, "Review XY product mappings", "مراجعة ربط منتجات XY")}
                    </Link>
                  </div>
                ) : null}

                <div className="space-y-3">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                    <div>
                      <div className="text-sm font-semibold text-slate-800">
                        {manualSearchQuery
                          ? tr(locale, "Search results", "نتائج البحث")
                          : tr(locale, "Products in this machine · refill quantities", "المنتجات الموجودة في هذا الجهاز · كميات التعبئة")}
                      </div>
                      <div className="text-xs text-slate-500">
                        {manualSearchQuery
                          ? tr(locale, "Searching the full active catalog. Clear search to return to this machine's refill list.", "يتم البحث في كامل المنتجات النشطة. امسح البحث للعودة إلى قائمة تعبئة هذا الجهاز.")
                          : tr(locale, "All configured XY products stay visible. Suggested quantities appear only for lanes that need refill; other products stay at zero.", "تظهر كل المنتجات المعيّنة في XY. تُقترح كمية فقط للخانات التي تحتاج تعبئة؛ وتبقى باقي المنتجات بكمية صفر.")}
                      </div>
                    </div>
                    <div className="text-xs font-medium text-slate-500">
                      {visibleMachineProductCatalog.length} {tr(locale, "products", "منتج")}
                    </div>
                  </div>

                  {!visibleMachineProductCatalog.length ? (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-6 text-center text-sm text-slate-500">
                      {manualSearchQuery
                        ? tr(locale, "No products match this search.", "لا توجد منتجات تطابق هذا البحث.")
                        : tr(locale, "No verified product assignments are available for this machine. Refresh XY or search the catalog.", "لا توجد تعيينات منتجات مؤكدة لهذا الجهاز. حدّث XY أو ابحث في الكتالوج.")}
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
                      {visibleMachineProductCatalog.map((candidate) => {
                        const availableForMachine = availableStockForMachine(candidate.product.id, selectedManualMachineId);
                        const remainingAfterRoute = remainingStockForRoute(candidate.product.id);
                        const selectedQty = unitQuantity(candidate.selectedQty);
                        const canIncrease = candidate.product.storageKnown && availableForMachine !== null && selectedQty < availableForMachine;
                        const sourceLabel = candidate.recommendedQty > 0
                          ? tr(locale, "Needs refill", "يحتاج تعبئة")
                          : candidate.sourceKinds.has("planogram")
                            ? tr(locale, "Assigned in XY · no refill suggested", "موجود في XY · لا يحتاج تعبئة الآن")
                            : tr(locale, "Catalog", "الكتالوج");

                        return (
                          <div
                            key={candidate.product.id}
                            data-route-product-id={candidate.product.id}
                            className={`p-3 ${selectedQty > 0 ? "bg-emerald-50/60" : ""}`}
                          >
                            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                              <div className="flex min-w-0 gap-3">
                                <ProductThumbnail imageUrl={candidate.product.imageUrl} name={candidate.product.name} size="sm" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <div className="font-medium text-slate-900">{candidate.product.name}</div>
                                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${candidate.recommendedQty > 0 ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>
                                      {sourceLabel}
                                    </span>
                                    {candidate.recommendedQty > 0 ? (
                                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                                        {tr(locale, "Suggested", "المقترح")} {candidate.recommendedQty}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="mt-0.5 text-xs text-slate-500">
                                    {candidate.product.sku ?? tr(locale, "No SKU", "لا يوجد SKU")}
                                    {candidate.product.storageKnown
                                      ? tr(locale, ` · Storage ${candidate.product.storageQty} · Available for this machine ${availableForMachine ?? 0} · Unassigned after route ${remainingAfterRoute ?? 0}`, ` · المخزون ${candidate.product.storageQty} · المتاح لهذا الجهاز ${availableForMachine ?? 0} · غير المخصص بعد الجولة ${remainingAfterRoute ?? 0}`)
                                      : tr(locale, " · Storage unknown", " · المخزون غير معروف")}
                                  </div>
                                  {candidate.slotCodes.size > 0 ? (
                                    <p className="mt-1 text-xs text-slate-500">
                                      {tr(locale, "XY selections", "خانات XY")}: {[...candidate.slotCodes].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).join(", ")}
                                    </p>
                                  ) : null}
                                  {candidate.lanes.length ? (
                                    <details className="mt-1 text-xs text-sky-900">
                                      <summary className="cursor-pointer font-medium">
                                        {candidate.lanes.length} {tr(locale, "lanes", "فتحات")}
                                      </summary>
                                      <div className="mt-1 space-y-1 rounded-lg bg-sky-50 p-2">
                                        {candidate.lanes.map((lane) => (
                                          <div key={lane.slotCode} className="flex flex-wrap justify-between gap-2">
                                            <span>{tr(locale, "Lane", "الفتحة")} {lane.slotCode}</span>
                                            <span>{tr(locale, `Current ${lane.currentQty} / Capacity ${lane.capacity} / Bring ${lane.neededQty}`, `الحالي ${lane.currentQty} / السعة ${lane.capacity} / أحضر ${lane.neededQty}`)}</span>
                                          </div>
                                        ))}
                                      </div>
                                    </details>
                                  ) : null}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                                <button
                                  type="button"
                                  className="btn-secondary min-w-10 px-2 py-1 text-sm"
                                  onClick={() => setDesiredManualQty(selectedManualMachineId, candidate.product.id, selectedQty - 1)}
                                  disabled={saving || selectedQty <= 0}
                                  aria-label={tr(locale, `Remove one ${candidate.product.name}`, `إنقاص وحدة من ${candidate.product.name}`)}
                                >
                                  −1
                                </button>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min={0}
                                  max={candidate.product.storageKnown && availableForMachine !== null ? availableForMachine : 0}
                                  step={1}
                                  value={selectedQty}
                                  onChange={(event) => setDesiredManualQty(selectedManualMachineId, candidate.product.id, Number(event.target.value) || 0)}
                                  className="field-input w-20 text-center font-semibold"
                                  disabled={saving || !candidate.product.storageKnown || availableForMachine === null}
                                  aria-label={tr(locale, `${candidate.product.name} quantity`, `كمية ${candidate.product.name}`)}
                                />
                                <button
                                  type="button"
                                  className="btn-secondary min-w-10 px-2 py-1 text-sm"
                                  onClick={() => setDesiredManualQty(selectedManualMachineId, candidate.product.id, selectedQty + 1)}
                                  disabled={saving || !canIncrease}
                                  aria-label={tr(locale, `Add one ${candidate.product.name}`, `زيادة وحدة من ${candidate.product.name}`)}
                                >
                                  +1
                                </button>
                                {candidate.recommendedQty > 0 && selectedQty !== candidate.recommendedQty ? (
                                  <button
                                    type="button"
                                    className="btn-secondary px-2 py-1 text-xs"
                                    onClick={() => setDesiredManualQty(selectedManualMachineId, candidate.product.id, candidate.recommendedQty)}
                                    disabled={saving || !candidate.product.storageKnown || availableForMachine === null}
                                  >
                                    {tr(locale, `Use ${candidate.recommendedQty}`, `استخدم ${candidate.recommendedQty}`)}
                                  </button>
                                ) : null}
                                {selectedQty > 0 ? (
                                  <button type="button" className="link-secondary text-xs" onClick={() => setManualStopQty(selectedManualMachineId, candidate.product.id, 0)} disabled={saving}>
                                    {tr(locale, "Clear", "مسح")}
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}


                </div>
              </div>
            ) : null}

            {allowAdminOverride ? (
              <label className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <input type="checkbox" checked={adminOverride} onChange={(event) => setAdminOverride(event.target.checked)} className="mt-1" disabled={saving} />
                <span>
                  <span className="block font-semibold">{tr(locale, "Admin override", "تجاوز إداري")}</span>
                  {tr(locale, "Allow a supervised quantity above the VMS recommendation. Verified storage remains the hard limit.", "السماح بكمية أعلى من توصية VMS تحت الإشراف. يظل المخزون المؤكد هو الحد الأقصى.")}
                </span>
              </label>
            ) : null}

            <div className="overflow-x-auto rounded-xl border bg-white">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Machine</th>
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2">{tr(locale, "Available storage qty", "كمية المخزون المتاحة")}</th>
                    <th className="px-3 py-2">Manual planned qty</th>
                    <th className="px-3 py-2">{tr(locale, "Remove", "إزالة")}</th>
                  </tr>
                </thead>
                <tbody>
                  {!selectedManualItems.length ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-8 text-center text-slate-500">
                        {selectedManualMachine
                          ? tr(locale, "No products assigned to this machine yet.", "لم يتم تحديد منتجات لهذا الجهاز بعد.")
                          : tr(locale, "Choose a machine first.", "اختر جهازًا أولاً.")}
                      </td>
                    </tr>
                  ) : (
                    selectedManualItems.map((item) => {
                      const product = productsById.get(item.productId);
                      const machine = machinesById.get(item.machineId);
                      const stockIssue = stockErrorByProduct.get(item.productId);
                      const available = availableStockForMachine(item.productId, item.machineId) ?? unitQuantity(stockIssue?.available_qty ?? product?.availableQty);
                      const storageKnown = Boolean(stockIssue) || product?.storageKnown === true;
                      const exceeds = storageKnown && (Boolean(stockIssue) || unitQuantity(item.quantity) > available);
                      return (
                        <tr key={`${item.machineId}-${item.productId}`} className={`border-t border-slate-200 ${stockIssue ? "bg-rose-50" : ""}`}>
                          <td className="px-3 py-2">{machineLabel(machine)}</td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-3">
                              <ProductThumbnail imageUrl={product?.imageUrl} name={product?.name} size="md" />
                              <div>
                                <div className="font-medium text-slate-900">{product?.name ?? tr(locale, "Unknown product", "منتج غير معروف")}</div>
                                <div className="text-xs text-slate-500">{product?.sku ?? tr(locale, "No SKU", "لا يوجد SKU")}</div>
                                {stockIssue ? <div className="mt-1 text-xs font-medium text-rose-700">{tr(locale, "Short", "النقص")} {stockIssue.shortage_qty} {tr(locale, "units across selected route plan.", "وحدة عبر خطة الجولة المحددة.")}</div> : null}
                              </div>
                            </div>
                          </td>
                          <td className={`px-3 py-2 ${exceeds ? "font-semibold text-rose-700" : ""}`}>{storageKnown ? available : tr(locale, "Unknown", "غير معروف")}</td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {[-1, 1, 5, 10].map((delta) => (
                                <button key={delta} type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => setDesiredManualQty(item.machineId, item.productId, item.quantity + delta)} disabled={saving || !storageKnown || (delta > 0 && item.quantity >= available)}>
                                  {delta > 0 ? `+${delta}` : delta}
                                </button>
                              ))}
                              <input
                                type="number"
                                min={0}
                                max={storageKnown ? available : 0}
                                step={1}
                                value={item.quantity}
                                onChange={(event) => setDesiredManualQty(item.machineId, item.productId, Number(event.target.value) || 0)}
                                className={`field-input w-24 ${exceeds ? "border-rose-300 bg-rose-50" : ""}`}
                                disabled={saving || !storageKnown}
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <button type="button" onClick={() => setManualStopQty(item.machineId, item.productId, 0)} className="link-secondary" disabled={saving}>
                              {tr(locale, "Remove", "إزالة")}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </FormSection>

      <div className="hidden" aria-hidden="true">
      <FormSection title="Refill recommendation rows">
        <p className="text-sm text-slate-500">Grouped by machine and product so you can review what each stop needs and adjust the final take when storage is short.</p>
        {!recommendationGroups.length ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
            <div>{recommendationEmptyMessage}</div>
            <div className="mt-2">You can still build the route manually above.</div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_220px_180px]">
              <FormField label="Search product">
                <input
                  value={recommendationSearch}
                  onChange={(event) => {
                    setRecommendationSearch(event.target.value);
                    setRecommendationPage(1);
                  }}
                  placeholder="Search product or machine"
                  className="field-input"
                  disabled={saving}
                />
              </FormField>
              <FormField label="Machine">
                <select
                  value={recommendationMachineFilter}
                  onChange={(event) => {
                    setRecommendationMachineFilter(event.target.value);
                    setRecommendationPage(1);
                  }}
                  className="field-input"
                  disabled={saving}
                >
                  <option value="">All machines</option>
                  {machineFilterOptions.map((machine) => (
                    <option key={machine.id} value={machine.id}>{machine.label}</option>
                  ))}
                </select>
              </FormField>
              <FormField label="Priority">
                <select
                  value={recommendationPriorityFilter}
                  onChange={(event) => {
                    setRecommendationPriorityFilter(event.target.value);
                    setRecommendationPage(1);
                  }}
                  className="field-input"
                  disabled={saving}
                >
                  <option value="">All priorities</option>
                  {priorityOrder.map((priority) => (
                    <option key={priority} value={priority}>{priority}</option>
                  ))}
                </select>
              </FormField>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-secondary text-xs" onClick={() => selectRecommendationGroups(filteredRecommendationGroups)} disabled={saving}>
                Add all recommended
              </button>
              <button type="button" className="btn-secondary text-xs" onClick={() => selectRecommendationGroups(recommendationGroups.filter((group) => group.priority === "critical"))} disabled={saving}>
                Select all critical
              </button>
              <button type="button" className="btn-secondary text-xs" onClick={() => selectRecommendationGroups(recommendationGroups.filter((group) => group.priority === "critical" || group.priority === "high"))} disabled={saving}>
                Select all high + critical
              </button>
              <button type="button" className="btn-secondary text-xs" onClick={() => selectRecommendationGroups(filteredRecommendationGroups)} disabled={saving}>
                Select all visible
              </button>
              <button type="button" className="btn-secondary text-xs" onClick={clearSelectedRecommendations} disabled={saving || !recommendationKeys.length}>
                {tr(locale, "Clear selected", "مسح المحدد")}
              </button>
              <label className="ml-auto flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={showNoRefillNeeded}
                  onChange={(event) => {
                    setShowNoRefillNeeded(event.target.checked);
                    setRecommendationPage(1);
                  }}
                  disabled={saving}
                />
                <span>Show rows with no refill needed</span>
              </label>
            </div>

            <div className="grid gap-3 md:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Locations in view</div>
                <div className="mt-2 text-2xl font-semibold text-slate-900">{filteredRecommendationSummary.locationCount}</div>
                <div className="mt-1 text-sm text-slate-500">{filteredRecommendationSummary.machineCount} machines match these filters</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Refill groups</div>
                <div className="mt-2 text-2xl font-semibold text-slate-900">{filteredRecommendationSummary.refillGroups}</div>
                <div className="mt-1 text-sm text-slate-500">Grouped by machine and location</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Storage short</div>
                <div className="mt-2 text-2xl font-semibold text-slate-900">{filteredRecommendationSummary.shortageUnits}</div>
                <div className="mt-1 text-sm text-slate-500">{filteredRecommendationSummary.shortageGroups} product groups need extra storage stock</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Selected final take</div>
                <div className="mt-2 text-2xl font-semibold text-slate-900">{selectedRecommendationSummary.totalFinalTakeQty}</div>
                <div className="mt-1 text-sm text-slate-500">{selectedRecommendationSummary.selectedProductsCount} products currently selected</div>
              </div>
            </div>

            <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700 md:grid-cols-3">
              <div>Selected products: <span className="font-semibold text-slate-900">{selectedRecommendationSummary.selectedProductsCount}</span></div>
              <div>Total recommended: <span className="font-semibold text-slate-900">{selectedRecommendationSummary.totalRecommendedQty}</span></div>
              <div>Total final take: <span className="font-semibold text-slate-900">{selectedRecommendationSummary.totalFinalTakeQty}</span></div>
            </div>

            <div className="space-y-3 md:hidden">
              {!mobileRecommendationGroups.length ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
                  {recommendationEmptyMessage}
                </div>
              ) : (
                mobileRecommendationGroups.map((familyGroup) => {
                  const familyExpanded = expandedRecommendationFamilyKeys[familyGroup.groupKey] ?? familyGroup.defaultExpanded;
                  return (
                    <section key={familyGroup.groupKey} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                      <button
                        type="button"
                        onClick={() => toggleRecommendationFamily(familyGroup.groupKey, familyGroup.defaultExpanded)}
                        className="flex w-full items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 text-left"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Product group</div>
                          <div className="mt-1 text-base font-semibold text-slate-900">{familyGroup.groupLabel}</div>
                          <div className="mt-1 text-xs text-slate-500">
                            {familyGroup.itemCount} items · {familyGroup.totalQuantity} units recommended
                          </div>
                        </div>
                        <div className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                          {familyExpanded ? "Hide" : "Show"}
                        </div>
                      </button>

                      {familyExpanded ? (
                        <div className="space-y-3 p-3">
                          {familyGroup.items.map((group) => {
                            const selected = Boolean(group.checked);
                            const expanded = expandedRecommendationGroups.includes(group.groupKey);
                            const selectable = recommendationGroupSelectable(group as RecommendationGroup);
                            const finalTake = finalTakeForGroup(group as RecommendationGroup);
                            const stockIssue = selected ? stockErrorByProduct.get(group.productId) : undefined;
                            const storageKnown = Boolean(stockIssue) || (group as RecommendationGroup).storageKnown;
                            const storageAvailable = stockIssue?.available_qty ?? unitQuantity((group as RecommendationGroup).storageAvailable);
                            const finalExceedsStorage = storageKnown && storageAvailable > 0 && finalTake > storageAvailable;
                            const finalIsZero = selected && finalTake === 0;
                            const finalHigherThanRecommended = selected && finalTake > (group as RecommendationGroup).recommendedTotal;
                            const finalLowerThanRecommended = selected && finalTake > 0 && finalTake < (group as RecommendationGroup).recommendedTotal;
                            const recommendationShortage = storageKnown ? Math.max(0, (group as RecommendationGroup).recommendedTotal - storageAvailable) : 0;
                            const noStorageAvailable = storageKnown && (group as RecommendationGroup).recommendedTotal > 0 && storageAvailable <= 0;
                            const storageUnknown = !storageKnown;
                            const recommendationGroup = group as RecommendationGroup;

                            return (
                              <article key={recommendationGroup.groupKey} className={`rounded-2xl border p-4 shadow-sm ${stockIssue ? "border-rose-200 bg-rose-50/70" : selected ? "border-emerald-300 bg-emerald-50/60" : "border-slate-200 bg-white"}`}>
                                <div className="flex items-start gap-3">
                                  <input
                                    type="checkbox"
                                    checked={selected}
                                    onChange={() => toggleRecommendationGroup(recommendationGroup)}
                                    className="mt-1 h-5 w-5 shrink-0"
                                    disabled={saving || !selectable}
                                    title={!selectable ? "No refill quantity is needed for this grouped recommendation." : undefined}
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <h3 className="break-words text-base font-semibold text-slate-900">{recommendationGroup.productName}</h3>
                                      <span className={`rounded-full px-2 py-1 text-xs font-semibold ${recommendationGroup.priority === "critical" ? "bg-rose-100 text-rose-800" : recommendationGroup.priority === "high" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>
                                        {recommendationGroup.priority}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-sm font-medium text-slate-700">{recommendationGroup.machineName}</p>
                                    <p className="mt-1 text-xs text-slate-500">{recommendationGroup.machineCode} - {locationLabel(recommendationGroup.locationName)}</p>
                                    <p className="mt-2 text-sm text-slate-600">{recommendationReasonSummary(recommendationGroup)}</p>
                                  </div>
                                </div>

                                <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Current</div>
                                    <div className="mt-1 text-lg font-semibold text-slate-900">{recommendationGroup.currentTotal}</div>
                                  </div>
                                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Capacity</div>
                                    <div className="mt-1 text-lg font-semibold text-slate-900">{recommendationGroup.targetTotal}</div>
                                  </div>
                                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Suggested</div>
                                    <div className="mt-1 text-lg font-semibold text-slate-900">{recommendationGroup.recommendedTotal}</div>
                                  </div>
                                  <div className={`rounded-xl border p-3 ${storageKnown && storageAvailable <= 0 ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
                                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Storage</div>
                                    <div className="mt-1 text-lg font-semibold text-slate-900">{storageUnknown ? "Unknown" : storageAvailable}</div>
                                  </div>
                                </div>

                                <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
                                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Slots</div>
                                  <div className="mt-1 text-sm text-slate-700">{recommendationGroup.slotsCount} slot{recommendationGroup.slotsCount === 1 ? "" : "s"} in this machine/location group</div>
                                  <div className="mt-1 text-sm text-slate-700">
                                    {storageUnknown ? tr(locale, "Storage is unverified. Product assignment is locked until the real balance loads.", "المخزون غير مؤكد. إضافة المنتجات مقفلة حتى يتم تحميل الرصيد الحقيقي.") : tr(locale, `Storage available ${storageAvailable} vs recommended ${recommendationGroup.recommendedTotal}`, `المخزون المتاح ${storageAvailable} مقابل التوصية ${recommendationGroup.recommendedTotal}`)}
                                  </div>
                                </div>

                                <div className="mt-4 space-y-3">
                                  <label className="block">
                                    <span className="mb-1 block text-sm font-medium text-slate-800">Final take</span>
                                    <input
                                      type="number"
                                      min={0}
                                      max={storageKnown ? storageAvailable : 0}
                                      step={1}
                                      value={finalTake}
                                      onChange={(event) => setRecommendationFinalTake(recommendationGroup, Number(event.target.value) || 0)}
                                      className={`field-input w-full ${finalExceedsStorage || stockIssue ? "border-rose-300 bg-rose-50" : ""}`}
                                      disabled={saving || !selected || !storageKnown}
                                      aria-label={`Final take for ${recommendationGroup.productName} at ${recommendationGroup.machineName}`}
                                    />
                                  </label>
                                  <div className="flex flex-wrap gap-2">
                                <button type="button" className="btn-secondary px-3 py-2 text-xs" onClick={() => setRecommendationFinalTake(recommendationGroup, recommendationGroup.recommendedTotal)} disabled={saving || !selected}>{tr(locale, "Use recommended", "استخدم التوصية")}</button>
                                <button type="button" className="btn-secondary px-3 py-2 text-xs" onClick={() => setRecommendationFinalTake(recommendationGroup, Math.ceil(recommendationGroup.recommendedTotal / 2))} disabled={saving || !selected}>{tr(locale, "Take half", "خذ النصف")}</button>
                                <button type="button" className="btn-secondary px-3 py-2 text-xs" onClick={() => setRecommendationFinalTake(recommendationGroup, storageAvailable)} disabled={saving || !selected || !storageKnown}>{tr(locale, "Take max available", "خذ الحد الأقصى المتاح")}</button>
                                <button type="button" className="btn-secondary px-3 py-2 text-xs" onClick={() => setRecommendationFinalTake(recommendationGroup, 0)} disabled={saving || !selected}>{tr(locale, "Clear", "مسح")}</button>
                                  </div>
                              {finalIsZero ? <div className="text-xs font-medium text-amber-700">{tr(locale, "Final take is 0.", "الكمية النهائية تساوي 0.")}</div> : null}
                              {finalHigherThanRecommended ? <div className="text-xs font-medium text-amber-700">{tr(locale, "Final take is higher than recommended.", "الكمية النهائية أعلى من التوصية.")}</div> : null}
                              {finalLowerThanRecommended ? <div className="text-xs text-slate-500">{tr(locale, "Taking less than recommended.", "يتم أخذ أقل من التوصية.")}</div> : null}
                              {storageUnknown ? <div className="text-xs font-medium text-amber-700">{tr(locale, "Storage is unverified, so product assignment is locked until the real balance loads.", "المخزون غير مؤكد، لذلك إضافة المنتجات مقفلة حتى يتم تحميل الرصيد الحقيقي.")}</div> : null}
                              {noStorageAvailable ? <div className="text-xs font-medium text-amber-700">{tr(locale, `Storage is currently 0, while this machine needs ${recommendationGroup.recommendedTotal}. Replenish storage before assigning it.`, `المخزون حاليًا 0، بينما يحتاج هذا الجهاز ${recommendationGroup.recommendedTotal}. عبئ المخزن قبل إضافته.`)}</div> : null}
                              {!noStorageAvailable && recommendationShortage > 0 ? <div className="text-xs text-amber-700">{tr(locale, `Storage has ${storageAvailable}; recommendation needs ${recommendationGroup.recommendedTotal}. Short by ${recommendationShortage}.`, `المخزون المتاح ${storageAvailable}؛ والتوصية تحتاج ${recommendationGroup.recommendedTotal}. النقص ${recommendationShortage}.`)}</div> : null}
                                  {stockIssue ? <div className="text-xs font-medium text-rose-700">Selected {stockIssue.selected_qty}, available {stockIssue.available_qty}, shortage {stockIssue.shortage_qty}.</div> : null}
                                </div>

                                <div className="mt-4 flex items-center justify-between gap-3">
                                  <button
                                    type="button"
                                    className="link-secondary"
                                    onClick={() => setExpandedRecommendationGroups((current) => toggleValue(current, recommendationGroup.groupKey))}
                                  >
                                {expanded ? tr(locale, "Hide slot details", "إخفاء تفاصيل الفتحة") : tr(locale, "Show slot details", "عرض تفاصيل الفتحة")}
                                  </button>
                                </div>

                                {expanded ? (
                                  <div className="mt-4 space-y-2">
                                    {recommendationGroup.rows.map((row) => (
                                      <div key={row.recommendation_key} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
                                        <div className="flex items-start justify-between gap-3">
                                          <div>
                                            <div className="font-medium text-slate-900">{row.slot_code || tr(locale, "VMS item", "عنصر VMS")}</div>
                                            <div className="mt-1 text-xs text-slate-500">{tr(locale, "Current", "الحالي")} {row.current_qty} / {tr(locale, "Target", "الهدف")} {formatRecommendationQty(row.capacity ?? row.par_qty)} / {tr(locale, "Suggested", "المقترح")} {recommendationQuantity(row)}</div>
                                          </div>
                                          <div className="text-xs font-medium text-slate-600">{row.priority ?? "-"}</div>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </article>
                            );
                          })}
                        </div>
                      ) : null}
                    </section>
                  );
                })
              )}
            </div>

            <div className="hidden overflow-x-auto rounded-xl border bg-white shadow-sm md:block">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-3 py-2" />
                    <th className="px-3 py-2">Machine</th>
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2">{tr(locale, "Slots count", "عدد الفتحات")}</th>
                    <th className="px-3 py-2">{tr(locale, "Current total", "الإجمالي الحالي")}</th>
                    <th className="px-3 py-2">{tr(locale, "Target total", "الإجمالي المستهدف")}</th>
                    <th className="px-3 py-2">{tr(locale, "Recommended take", "الكمية الموصى بها")}</th>
                    <th className="px-3 py-2">Final Take</th>
                    <th className="px-3 py-2">Storage</th>
                    <th className="px-3 py-2">Priority</th>
                    <th className="px-3 py-2">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {!filteredRecommendationGroups.length ? (
                    <tr>
                      <td colSpan={11} className="px-3 py-8 text-center text-slate-500">
                        {recommendationEmptyMessage}
                      </td>
                    </tr>
                  ) : (
                    pagedRecommendationGroups.map((group, index) => {
                      const previousGroup = index > 0 ? pagedRecommendationGroups[index - 1] : null;
                      const locationSectionLabel = optionalLocationLabel(group.locationName) || group.machineName;
                      const previousLocationSectionLabel = previousGroup ? optionalLocationLabel(previousGroup.locationName) || previousGroup.machineName : null;
                      const showLocationHeader = previousLocationSectionLabel !== locationSectionLabel;
                      const selected = isRecommendationGroupSelected(group);
                      const expanded = expandedRecommendationGroups.includes(group.groupKey);
                      const selectable = recommendationGroupSelectable(group);
                      const finalTake = finalTakeForGroup(group);
                      const stockIssue = selected ? stockErrorByProduct.get(group.productId) : undefined;
                      const storageKnown = Boolean(stockIssue) || group.storageKnown;
                      const storageAvailable = stockIssue?.available_qty ?? unitQuantity(group.storageAvailable);
                      const finalExceedsStorage = storageKnown && storageAvailable > 0 && finalTake > storageAvailable;
                      const finalIsZero = selected && finalTake === 0;
                      const finalHigherThanRecommended = selected && finalTake > group.recommendedTotal;
                      const finalLowerThanRecommended = selected && finalTake > 0 && finalTake < group.recommendedTotal;
                      const recommendationShortage = storageKnown ? Math.max(0, group.recommendedTotal - storageAvailable) : 0;
                      const noStorageAvailable = storageKnown && group.recommendedTotal > 0 && storageAvailable <= 0;
                      const storageUnknown = !storageKnown;
                      const showStockIssue = Boolean(stockIssue);

                      return (
                        <Fragment key={group.groupKey}>
                          {showLocationHeader ? (
                            <tr className="border-t border-slate-200 bg-slate-100/80">
                              <td colSpan={11} className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                                {locationSectionLabel}
                              </td>
                            </tr>
                          ) : null}
                          <tr className={`border-t border-slate-200 ${stockIssue ? "bg-rose-50" : ""}`}>
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={selected}
                                onChange={() => toggleRecommendationGroup(group)}
                                className="h-4 w-4"
                                disabled={saving || !selectable}
                                title={!selectable ? "No refill quantity is needed for this grouped recommendation." : undefined}
                              />
                            </td>
                            <td className="px-3 py-2 font-medium">
                              <div>{group.machineName}</div>
                              <div className="text-xs font-normal text-slate-500">{group.machineCode}</div>
                              {optionalLocationLabel(group.locationName) ? <div className="text-xs font-normal text-slate-500">{optionalLocationLabel(group.locationName)}</div> : null}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-slate-900">{group.productName}</div>
                              <div className="mt-1 text-xs text-slate-500">{recommendationReasonSummary(group)}</div>
                              <div className="mt-1 text-xs text-slate-600">{storageUnknown ? `Storage unknown / Needed ${group.recommendedTotal}` : `Storage ${storageAvailable} / Recommended ${group.recommendedTotal}`}</div>
                            </td>
                            <td className="px-3 py-2">{group.slotsCount}</td>
                            <td className="px-3 py-2">{group.currentTotal}</td>
                            <td className="px-3 py-2">{group.targetTotal}</td>
                            <td className="px-3 py-2 font-semibold text-slate-900">{group.recommendedTotal}</td>
                            <td className="min-w-[260px] px-3 py-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  type="number"
                                  min={0}
                                  max={storageKnown ? storageAvailable : 0}
                                  step={1}
                                  value={finalTake}
                                  onChange={(event) => setRecommendationFinalTake(group, Number(event.target.value) || 0)}
                                  className={`field-input w-24 ${finalExceedsStorage || showStockIssue ? "border-rose-300 bg-rose-50" : ""}`}
                                  disabled={saving || !selected || !storageKnown}
                                  aria-label={`Final take for ${group.productName} at ${group.machineName}`}
                                />
                                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => setRecommendationFinalTake(group, group.recommendedTotal)} disabled={saving || !selected}>{tr(locale, "Use recommended", "استخدم التوصية")}</button>
                                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => setRecommendationFinalTake(group, Math.ceil(group.recommendedTotal / 2))} disabled={saving || !selected}>{tr(locale, "Take half", "خذ النصف")}</button>
                                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => setRecommendationFinalTake(group, storageAvailable)} disabled={saving || !selected || !storageKnown}>{tr(locale, "Take max available", "خذ الحد الأقصى المتاح")}</button>
                                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => setRecommendationFinalTake(group, 0)} disabled={saving || !selected}>{tr(locale, "Clear", "مسح")}</button>
                              </div>
                              {finalIsZero ? <div className="mt-1 text-xs font-medium text-amber-700">{tr(locale, "Final take is 0.", "الكمية النهائية تساوي 0.")}</div> : null}
                              {finalHigherThanRecommended ? <div className="mt-1 text-xs font-medium text-amber-700">{tr(locale, "Final take is higher than recommended.", "الكمية النهائية أعلى من التوصية.")}</div> : null}
                              {finalLowerThanRecommended ? <div className="mt-1 text-xs text-slate-500">{tr(locale, "Taking less than recommended.", "يتم أخذ أقل من التوصية.")}</div> : null}
                              {storageUnknown ? <div className="mt-1 text-xs font-medium text-amber-700">{tr(locale, "Storage is unverified, so product assignment is locked until the real balance loads.", "المخزون غير مؤكد، لذلك إضافة المنتجات مقفلة حتى يتم تحميل الرصيد الحقيقي.")}</div> : null}
                              {noStorageAvailable ? <div className="mt-1 text-xs font-medium text-amber-700">{tr(locale, `Storage is currently 0, while this machine needs ${group.recommendedTotal}. Replenish storage before assigning it.`, `المخزون حاليًا 0، بينما يحتاج هذا الجهاز ${group.recommendedTotal}. عبئ المخزن قبل إضافته.`)}</div> : null}
                              {!noStorageAvailable && recommendationShortage > 0 ? <div className="mt-1 text-xs text-amber-700">{tr(locale, `Storage has ${storageAvailable}; recommendation needs ${group.recommendedTotal}. Short by ${recommendationShortage}.`, `المخزون المتاح ${storageAvailable}؛ والتوصية تحتاج ${group.recommendedTotal}. النقص ${recommendationShortage}.`)}</div> : null}
                              {stockIssue ? <div className="mt-1 text-xs font-medium text-rose-700">Selected {stockIssue.selected_qty}, available {stockIssue.available_qty}, shortage {stockIssue.shortage_qty}.</div> : null}
                            </td>
                            <td className={`px-3 py-2 ${finalExceedsStorage || showStockIssue ? "font-semibold text-rose-700" : ""}`}>{storageUnknown ? "Unknown" : storageAvailable}</td>
                            <td className="px-3 py-2">{group.priority}</td>
                            <td className="px-3 py-2">
                              <button
                                type="button"
                                className="link-secondary"
                                onClick={() => setExpandedRecommendationGroups((current) => toggleValue(current, group.groupKey))}
                              >
                                {expanded ? "Hide" : "Expand"}
                              </button>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr className="border-t border-slate-200 bg-slate-50">
                              <td colSpan={11} className="px-3 py-3">
                                <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                                  <table className="min-w-full text-left text-xs">
                                    <thead className="bg-slate-50 text-slate-500">
                                      <tr>
                                        <th className="px-3 py-2">Slot</th>
                                        <th className="px-3 py-2">Current</th>
                                        <th className="px-3 py-2">Target</th>
                                        <th className="px-3 py-2">{tr(locale, "Recommended take", "الكمية الموصى بها")}</th>
                                        <th className="px-3 py-2">Priority</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {group.rows.map((row) => (
                                        <tr key={row.recommendation_key} className="border-t border-slate-100">
                                          <td className="px-3 py-2">{row.slot_code || "VMS item"}</td>
                                          <td className="px-3 py-2">{row.current_qty}</td>
                                          <td className="px-3 py-2">{formatRecommendationQty(row.capacity ?? row.par_qty)}</td>
                                          <td className="px-3 py-2 font-semibold">{recommendationQuantity(row)}</td>
                                          <td className="px-3 py-2">{row.priority ?? "-"}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {filteredRecommendationGroups.length > RECOMMENDATION_PAGE_SIZE ? (
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
                <div>
                  Showing {(visibleRecommendationPage - 1) * RECOMMENDATION_PAGE_SIZE + 1}-{Math.min(visibleRecommendationPage * RECOMMENDATION_PAGE_SIZE, filteredRecommendationGroups.length)} of {filteredRecommendationGroups.length}
                </div>
                <div className="flex gap-2">
                  <button type="button" className="btn-secondary" onClick={() => setRecommendationPage((page) => Math.max(1, page - 1))} disabled={saving || visibleRecommendationPage <= 1}>
                    Previous
                  </button>
                  <button type="button" className="btn-secondary" onClick={() => setRecommendationPage((page) => Math.min(totalRecommendationPages, page + 1))} disabled={saving || visibleRecommendationPage >= totalRecommendationPages}>
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </FormSection>
      </div>
      </div>
      ) : null}

      {builderStep === "machines" ? (
        <FormSection title={tr(locale, "Choose route machines", "اختر أجهزة الجولة")} description={creationMode === "stops_only" ? tr(locale, "Select only the machines this operator should visit. Exact products can be added later at storage.", "حدد فقط الأجهزة التي يجب على هذا المشغّل زيارتها. يمكن إضافة المنتجات الدقيقة لاحقًا في المخزن.") : tr(locale, "Select only the machines for this operator. Snacky calculates their XY refill quantities now; you will review the calculation before anything is created.", "حدد فقط أجهزة هذا المشغّل. سيحسب Snacky كميات التعبئة من XY الآن، وستراجع الحساب قبل إنشاء أي شيء.")}>
          {!machines.length ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
              {tr(locale, "No active machines found. Create a machine first.", "لم يتم العثور على أجهزة نشطة. أنشئ جهازًا أولًا.")}
            </div>
          ) : (
            <div className="space-y-4">
              {machineIds.some((machineId) => staleRecommendationMachineIds.has(machineId)) ? (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
                  <div className="font-semibold">{tr(locale, "Fresh VMS stock required for automatic quantities", "مطلوب مخزون VMS حديث للكميات التلقائية")}</div>
                  <p className="mt-1">{tr(locale, "One or more selected machines have a stock snapshot older than 72 hours. Manual route planning remains available, but Snacky OS will not apply stale suggestions.", "لدى جهاز واحد أو أكثر من الأجهزة المحددة لقطة مخزون أقدم من 72 ساعة. يظل التخطيط اليدوي للجولة متاحًا، لكن Snacky OS لن يطبق مقترحات قديمة.")}</p>
                  <Link href="/vms-import" className="mt-2 inline-flex font-semibold underline">{tr(locale, "Import fresh VMS stock", "استيراد مخزون VMS حديث")}</Link>
                </div>
              ) : null}
              <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-sm font-semibold text-slate-950">{tr(locale, `${machineIds.length} of ${machines.length} machines selected`, `تم تحديد ${machineIds.length} من ${machines.length} أجهزة`)}</div>
                  <div className="mt-1 text-xs text-slate-500">{tr(locale, "Tap a machine once to include it. There is no second machine selector later.", "اضغط على الجهاز مرة واحدة لتضمينه. لن يوجد محدد أجهزة ثانٍ لاحقًا.")}</div>
                </div>
                {creationMode === "full" ? (
                  <button
                    type="button"
                    className="btn-primary justify-center"
                    onClick={() => void generateSmartPlan()}
                    disabled={saving || smartPlanning || !machineIds.length || !fullRouteAvailable}
                  >
                    {smartPlanning
                      ? tr(locale, "Generating smart plan…", "جارٍ إنشاء الخطة الذكية…")
                      : smartPlan
                        ? tr(locale, "Regenerate smart plan", "إعادة إنشاء الخطة الذكية")
                        : tr(locale, "Generate smart plan", "إنشاء خطة ذكية")}
                  </button>
                ) : null}
                {creationMode === "full" && machineIds.some((machineId) => (recommendationGroupsByMachine.get(machineId) ?? []).some((group) => group.defaultFinalTakeTotal > 0)) ? (
                  <button type="button" className="btn-secondary justify-center" onClick={() => applySuggestedQuantities(machineIds)} disabled={saving || machineIds.every((machineId) => staleRecommendationMachineIds.has(machineId))}>
                    {tr(locale, "Add suggestions for selected machines", "إضافة مقترحات الأجهزة المحددة")}
                  </button>
                ) : null}
              </div>

              <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3" aria-label={tr(locale,"Find route machines","البحث عن ماكينات الجولة")}>
                <label className="block text-sm font-semibold text-slate-800">{tr(locale,"Search machine name, site or code","البحث بالماكينة أو الموقع أو الرمز")}<input type="search" className="field-input mt-1" value={machineChoiceSearch} onChange={event=>setMachineChoiceSearch(event.target.value)} onKeyDown={event=>{if(event.key==="Enter")event.preventDefault();}} placeholder={tr(locale,"Search machines…","ابحث عن ماكينة…")}/></label>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" aria-pressed={!selectedMachinesOnly} className={!selectedMachinesOnly?"btn-primary":"btn-secondary"} onClick={()=>setSelectedMachinesOnly(false)}>{tr(locale,"All machines","كل الماكينات")}</button>
                  <button type="button" aria-pressed={selectedMachinesOnly} className={selectedMachinesOnly?"btn-primary":"btn-secondary"} onClick={()=>setSelectedMachinesOnly(true)}>{tr(locale,"Selected only","المحددة فقط")} ({machineIds.length})</button>
                  {machineChoiceSearch||selectedMachinesOnly?<button type="button" className="btn-secondary" onClick={()=>{setMachineChoiceSearch("");setSelectedMachinesOnly(false);}}>{tr(locale,"Clear filters","إلغاء التصفية")}</button>:null}
                </div>
                <p className="text-xs text-slate-600" role="status"><bdi>{visibleMachineChoices.length}/{machines.length}</bdi> {tr(locale,"machines shown. Filters do not remove any selected stops.","ماكينة معروضة. التصفية لا تزيل أي موقع محدد.")}</p>
              </section>
              {!visibleMachineChoices.length?<div className="rounded-xl border border-dashed p-5 text-center text-sm text-slate-600">{tr(locale,"No machines match this view. Clear the filters to see all machines.","لا توجد ماكينات مطابقة. امسح التصفية لعرض جميع الماكينات.")}</div>:null}
              <div className="grid gap-3 lg:grid-cols-2">
                {visibleMachineChoices.map((machine) => {
                  const selected = machineIds.includes(machine.id);
                  const recommendationsForMachine = (recommendationGroupsByMachine.get(machine.id) ?? []).filter((group) => group.defaultFinalTakeTotal > 0);
                  const recommendationsAreStale = staleRecommendationMachineIds.has(machine.id);
                  const recommendedUnits = recommendationsForMachine.reduce((sum, group) => sum + unitQuantity(group.defaultFinalTakeTotal), 0);
                  const assignedItems = manualItemsByMachine.get(machine.id) ?? [];
                  const assignedUnits = assignedItems.reduce((sum, item) => sum + unitQuantity(item.quantity), 0);
                  return (
                    <div key={machine.id} className={`rounded-2xl border p-4 transition ${selected ? "border-[var(--snacky-primary)] bg-emerald-50/70" : "border-slate-200 bg-white hover:border-slate-400"}`}>
                      <div className="flex items-start gap-3">
                        <input
                          id={`route-machine-${machine.id}`}
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleRouteMachine(machine.id)}
                          className="mt-1 h-5 w-5 shrink-0"
                          disabled={saving || smartPlanning || uncertainRouteSave}
                        />
                        <label htmlFor={`route-machine-${machine.id}`} className="min-w-0 flex-1 cursor-pointer">
                          <span className="block font-semibold text-slate-950">{machineLabel(machine)}</span>
                          <span className="mt-0.5 block text-xs text-slate-500">{machineMetaLabel(machine)}</span>
                        </label>
                        {selected ? <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-800">{tr(locale, "Included", "مضاف")}</span> : null}
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-600">
                          <span className="block text-slate-500">{tr(locale, "XY calculation", "حساب XY")}</span>
                          <span className="font-semibold text-slate-900">{recommendationsForMachine.length} {tr(locale, "products", "منتجات")} · {recommendedUnits} {tr(locale, "units", "وحدة")}</span>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-600">
                          <span className="block text-slate-500">{tr(locale, "Selected", "المحدد")}</span>
                          <span className="font-semibold text-slate-900">{assignedItems.length} {tr(locale, "products", "منتجات")} · {assignedUnits} {tr(locale, "units", "وحدة")}</span>
                        </div>
                      </div>
                      {selected && creationMode === "full" && recommendationsForMachine.length ? (
                        <button type="button" className="btn-secondary mt-3 w-full justify-center" onClick={() => applySuggestedQuantities([machine.id])} disabled={saving || recommendationsAreStale}>
                          {tr(locale, "Use suggested quantities", "استخدام الكميات المقترحة")}
                        </button>
                      ) : null}
                      {recommendationsAreStale ? <p className="mt-2 text-xs font-medium text-amber-700">{tr(locale, "Snapshot older than 72 hours — enter verified quantities manually.", "لقطة المخزون أقدم من 72 ساعة — أدخل الكميات التي تم التحقق منها يدويًا.")}</p> : null}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </FormSection>
      ) : null}

      {builderStep === "review" ? (
        <FormSection title={tr(locale, "Final review before creating route", "المراجعة النهائية قبل إنشاء الجولة")} description={tr(locale, "Confirm the chosen operator, selected machines, and calculated refill quantities. Until you press Create route, this is only a plan and no stock is reserved.", "أكد المشغّل المختار والأجهزة المحددة وكميات التعبئة المحسوبة. حتى تضغط إنشاء الجولة، تظل هذه مجرد خطة ولا يتم حجز أي مخزون.")}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Route date", "تاريخ الجولة")}</div>
              <div className="mt-1 font-semibold text-slate-950">{routeDate || "-"}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Assignment", "الإسناد")}</div>
              <div className="mt-1 font-semibold text-slate-950">{assignmentMode === "assigned" ? operators.find((operator) => operator.id === operatorId)?.full_name ?? tr(locale, "Missing performer", "المنفذ غير محدد") : tr(locale, "Unassigned / claimable", "غير مسندة / قابلة للاستلام")}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Machine stops", "مواقع الأجهزة")}</div>
              <div className="mt-1 font-semibold text-slate-950">{machineIds.length}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, "Route products", "منتجات الجولة")}</div>
              <div className="mt-1 font-semibold text-slate-950">{creationMode === "stops_only" ? tr(locale, "Add later at storage", "تُضاف لاحقًا في المخزن") : tr(locale, `${selectedProducts.length} products · ${plannedRouteStock.reduce((sum, item) => sum + unitQuantity(item.quantity), 0)} units`, `${selectedProducts.length} منتجات · ${plannedRouteStock.reduce((sum, item) => sum + unitQuantity(item.quantity), 0)} وحدة`)}</div>
            </div>
          </div>

          <div className="space-y-3">
            {machineIds.map((machineId, index) => {
              const machine = machinesById.get(machineId);
              if (!machine) return null;
              const items = sortedManualStopItems.filter((item) => item.machineId === machineId);
              const units = items.reduce((sum, item) => sum + unitQuantity(item.quantity), 0);
              return (
                <article key={machineId} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr(locale, `Stop ${index + 1}`, `الموقع ${index + 1}`)}</div>
                      <div className="mt-1 font-semibold text-slate-950">{machineLabel(machine)}</div>
                      <div className="text-xs text-slate-500">{machineMetaLabel(machine)}</div>
                    </div>
                    <div className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700">
                      {creationMode === "stops_only" ? tr(locale, "Products later", "المنتجات لاحقًا") : tr(locale, `${items.length} products · ${units} units`, `${items.length} منتجات · ${units} وحدة`)}
                    </div>
                  </div>
                  {creationMode === "full" ? (
                    items.length ? (
                      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                        {items.map((item) => {
                          const product = productsById.get(item.productId);
                          return (
                            <div key={`${machineId}:${item.productId}`} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                              <span className="min-w-0 truncate text-slate-800">{product?.name ?? tr(locale, "Unknown product", "منتج غير معروف")}</span>
                              <span className="shrink-0 rounded-full bg-white px-2 py-1 font-semibold text-slate-950">{item.quantity}</span>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="mt-3 rounded-xl border border-dashed border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{tr(locale, "This machine has no products. It will still be included as a planned stop.", "لا توجد منتجات لهذا الجهاز. سيبقى مضافًا كموقع مخطط.")}</div>
                    )
                  ) : null}
                </article>
              );
            })}
          </div>

          {adminOverride && creationMode === "full" ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-950">{tr(locale, "Recommendation override is enabled. Verified storage remains the hard limit.", "تجاوز التوصية مفعّل. يظل المخزون المؤكد هو الحد الأقصى.")}</div>
          ) : null}
        </FormSection>
      ) : null}

      <div className="route-builder-footer sticky bottom-0 z-20 -mx-3 flex flex-col gap-2 border-t border-slate-200 bg-white/95 px-3 py-3 backdrop-blur sm:static sm:mx-0 sm:flex-row sm:border-0 sm:bg-transparent sm:p-0">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 sm:flex-1">
          <div className="font-semibold text-slate-900">
            {builderStep === "details" ? tr(locale, "Start with the route date and assignment", "ابدأ بتاريخ الجولة والإسناد") : builderStep === "machines" ? tr(locale, `${machineIds.length} machine stops selected`, `تم تحديد ${machineIds.length} مواقع أجهزة`) : creationMode === "stops_only" ? tr(locale, `${machineIds.length} machine stops planned · products added later at storage`, `${machineIds.length} مواقع أجهزة مخططة · تضاف المنتجات لاحقًا في المخزن`) : tr(locale, `${selectedProducts.length} products selected · ${plannedRouteStock.reduce((sum, item) => sum + unitQuantity(item.quantity), 0)} total units`, `${selectedProducts.length} منتجات محددة · ${plannedRouteStock.reduce((sum, item) => sum + unitQuantity(item.quantity), 0)} وحدة إجمالًا`)}
          </div>
          <div className="mt-1 text-xs text-slate-500">{tr(locale, `Step ${activeBuilderStepIndex + 1} of ${builderSteps.length}`, `الخطوة ${activeBuilderStepIndex + 1} من ${builderSteps.length}`)}</div>
        </div>
        {builderStep !== "details" ? <button type="button" className="btn-secondary justify-center" onClick={goBackOneStep} disabled={saving}>{tr(locale, "Back", "رجوع")}</button> : null}
        {builderStep === "details" ? <button type="button" className="btn-primary justify-center" onClick={continueFromDetails} disabled={saving}>{tr(locale, "Choose machines", "اختر الأجهزة")}</button> : null}
        {builderStep === "machines" ? <button type="button" className="btn-primary justify-center" onClick={continueFromMachines} disabled={saving}>{creationMode === "full" ? tr(locale, "Review XY calculation", "راجع حساب XY") : tr(locale, "Review route", "راجع الجولة")}</button> : null}
        {builderStep === "products" ? <button type="button" className="btn-primary justify-center" onClick={continueFromProducts} disabled={saving}>{tr(locale, "Review route", "راجع الجولة")}</button> : null}
        {builderStep === "review" ? (
          <div className="flex flex-col gap-1">
            <button type="submit" className="btn-primary justify-center disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto" disabled={saving}>
              {saving ? tr(locale, "Saving route — do not click again...", "جارٍ حفظ الجولة — لا تضغط مرة ثانية...")
                : uncertainRouteSave ? tr(locale, "Check previous save safely", "التحقق من الحفظ السابق بأمان")
                : creationMode === "stops_only" ? tr(locale, "Plan route stops", "تخطيط مواقع الجولة")
                : tr(locale, "Create route", "إنشاء جولة")}
            </button>
            {uncertainRouteSave ? <span role="status" className="text-xs text-amber-800">
              {tr(locale, "The previous save is not confirmed. This retries the SAME request and will not create a second route; check Routes before starting another.", "لم يتأكد الحفظ السابق. سيُعاد نفس الطلب دون إنشاء جولة ثانية؛ راجع الجولات قبل بدء طلب جديد.")}
            </span> : null}
          </div>
        ) : null}
        <SecondaryButton href="/routes">{tr(locale, "Cancel", "إلغاء")}</SecondaryButton>
      </div>
    </form>
  );
}
