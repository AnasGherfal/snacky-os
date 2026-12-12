/** UI-only checks aligned with the existing Complete Stop client guards.
 * Stock, proof and cash commit remain authoritative on the server.
 * No additional XY screenshot or manual quantity-save step is introduced.
 */
export type StopReadinessKind = "refill-confirmation" | "cleaning" | "photo" | "smart-return" | "smart-xy" | "compressor" | "cash" | "final-machine-review" | "photo-inspection" | "operator-self-review" | "banknote-topup";
export type StopReadinessStep = {
  kind: StopReadinessKind;
  anchor: string;
  done: boolean;
};

export type StopReadinessInput = {
  refillConfirmationRequired?: boolean;
  refillConfirmationReady?: boolean;
  cleaningDone: boolean;
  savedPhoto: boolean;
  selectedPhoto: boolean;
  photoSaving: boolean;
  smartReturnRequired: number;
  smartReturnOutstanding: number;
  smartXyRequired: number;
  smartXyOutstanding: number;
  compressorInstalled: boolean;
  compressorProofReady: boolean;
  submitting: boolean;
  cashRequired?: boolean;
  cashReady?: boolean;
  banknoteRequired?: boolean;
  banknoteReady?: boolean;
  operatorSelfReviewRequired?: boolean;
  operatorSelfReviewReady?: boolean;
  photoReviewRequired?: boolean;
  photoReviewReady?: boolean;
  photoReviewWorking?: boolean;
  finalMachineReviewRequired?: boolean;
  finalMachineReviewReady?: boolean;
};

export function getStopCompletionReadiness(input: StopReadinessInput) {
  const steps: StopReadinessStep[] = [
    ...(input.refillConfirmationRequired ? [{kind: "refill-confirmation" as const, anchor: "actual-refill", done: input.refillConfirmationReady === true}] : []),
    {kind: "cleaning", anchor: "cleaning-checklist", done: input.cleaningDone},
    {
      kind: "photo", anchor: "refill-proof",
      // A locally selected photo is uploaded by the existing completion handler.
      // It is not labelled "saved" until server upload confirms it.
      done: !input.photoSaving && (input.savedPhoto || input.selectedPhoto),
    },
  ];
  if (input.smartReturnRequired > 0 || input.smartReturnOutstanding > 0) {
    steps.push({
      kind: "smart-return", anchor: "smart-route-changes",
      done: input.smartReturnOutstanding === 0,
    });
  }
  if (input.smartXyRequired > 0 || input.smartXyOutstanding > 0) {
    steps.push({
      kind: "smart-xy", anchor: "smart-route-changes",
      done: input.smartXyOutstanding === 0,
    });
  }
  if (input.cashRequired) {
    steps.push({ kind: "cash", anchor: "cash-collection", done: Boolean(input.cashReady) });
  }
  if (input.banknoteRequired) {
    steps.push({ kind: "banknote-topup", anchor: "banknote-topup", done: input.banknoteReady === true });
  }
  if (input.compressorInstalled) {
    steps.push({
      kind: "compressor", anchor: "compressor-safety",
      done: input.compressorProofReady,
    });
  }
  if(input.photoReviewRequired)steps.push({kind:"photo-inspection",anchor:"machine-photo-inspector",done:Boolean(input.photoReviewReady)&&!input.photoReviewWorking});
  if(input.finalMachineReviewRequired)steps.push({kind:"final-machine-review",anchor:"final-machine-review",done:Boolean(input.finalMachineReviewReady)});
  if(input.operatorSelfReviewRequired)steps.push({kind:"operator-self-review",anchor:"operator-self-review",done:input.operatorSelfReviewReady===true});
  const missing = steps.filter(step => !step.done);
  const busy = input.submitting || input.photoSaving || Boolean(input.photoReviewWorking);
  return {
    steps,
    missing,
    completedCount: steps.length - missing.length,
    remainingCount: missing.length,
    busy,
    canComplete: missing.length === 0 && !busy,
    next: missing[0] ?? null,
  };
}

/** An operator's own declaration, not an AI finding or a digital verification. */
export const OPERATOR_SELF_REVIEW_CHECKS = ["products","quantities","machine_screen","proof_photo","accountability"] as const;
export type OperatorSelfReviewCheck = typeof OPERATOR_SELF_REVIEW_CHECKS[number];
export function operatorSelfReviewComplete(value:unknown):boolean{
 return Array.isArray(value)&&value.length===OPERATOR_SELF_REVIEW_CHECKS.length&&OPERATOR_SELF_REVIEW_CHECKS.every(check=>value.includes(check));
}

/** A physical declaration must match each submitted total and cover all planned/picked products. */
export function physicalRefillConfirmationComplete(requiredIds: Iterable<string>, filledItems: readonly {productId:string;quantity:number}[], value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return filledItems.length===0 && [...requiredIds].length===0;
  const confirmations = value as Record<string,unknown>;
  const submitted = new Map(filledItems.map(item=>[String(item.productId),item.quantity]));
  return submitted.size===filledItems.length && [...requiredIds].every(id=>submitted.has(id)) && filledItems.every(item=>Number.isSafeInteger(item.quantity) && item.quantity>=0 && Object.hasOwn(confirmations,item.productId) && confirmations[item.productId]===item.quantity);
}
