import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getStopCompletionReadiness, OPERATOR_SELF_REVIEW_CHECKS, operatorSelfReviewComplete, physicalRefillConfirmationComplete } from "../src/lib/operator-stop-readiness.ts";

const base = {
  cleaningDone: false,
  savedPhoto: false,
  selectedPhoto: false,
  photoSaving: false,
  smartReturnRequired: 0,
  smartReturnOutstanding: 0,
  smartXyRequired: 0,
  smartXyOutstanding: 0,
  compressorInstalled: false,
  compressorProofReady: false,
  submitting: false,
};

test("new stop shows only existing cleaning/photo checks; no extra XY screenshot step", () => {
  const result = getStopCompletionReadiness(base);
  assert.deepEqual(result.missing.map(x => x.kind), ["cleaning", "photo"]);
  assert.equal(result.remainingCount, 2);
  assert.equal(result.canComplete, false);
  assert.deepEqual(result.steps.map(x => x.anchor), ["cleaning-checklist", "refill-proof"]);
});

test("an existing or locally selected final photo permits existing completion upload path", () => {
  for (const flags of [{savedPhoto:true}, {selectedPhoto:true}]) {
    const result = getStopCompletionReadiness({...base,cleaningDone:true,...flags});
    assert.equal(result.canComplete, true);
    assert.equal(result.remainingCount, 0);
  }
  const saving = getStopCompletionReadiness({...base,cleaningDone:true,selectedPhoto:true,photoSaving:true});
  assert.equal(saving.canComplete,false);
  assert.equal(saving.next?.kind,"photo");
  assert.equal(saving.busy,true);
  assert.equal(getStopCompletionReadiness({...base,cleaningDone:true,savedPhoto:true,submitting:true}).canComplete,false);
});

test("Smart Route returns and queued/saved XY product changes follow existing completion rules",()=>{
  const ready = getStopCompletionReadiness({
    ...base, cleaningDone:true, savedPhoto:true,
    smartReturnRequired:2, smartReturnOutstanding:0,
    smartXyRequired:2, smartXyOutstanding:0,
  });
  assert.equal(ready.canComplete,true);
  assert.deepEqual(ready.steps.map(x=>x.kind),["cleaning","photo","smart-return","smart-xy"]);
  const blocked = getStopCompletionReadiness({
    ...base, cleaningDone:true, savedPhoto:true,
    smartReturnRequired:2, smartReturnOutstanding:1,
    smartXyRequired:2, smartXyOutstanding:1,
  });
  assert.equal(blocked.canComplete,false);
  assert.deepEqual(blocked.missing.map(x=>x.kind),["smart-return","smart-xy"]);
  assert.ok(blocked.missing.every(x=>x.anchor==="smart-route-changes"));
});

test("compressor proof is required only when machine configuration installs the safety check",()=>{
  const noCompressor = getStopCompletionReadiness({...base,cleaningDone:true,savedPhoto:true});
  assert.equal(noCompressor.canComplete,true);
  assert.ok(noCompressor.steps.every(s=>s.kind!=="compressor"));
  const installed = getStopCompletionReadiness({...base,cleaningDone:true,savedPhoto:true,compressorInstalled:true});
  assert.deepEqual(installed.missing.map(x=>x.kind),["compressor"]);
  assert.equal(installed.next?.anchor,"compressor-safety");
  assert.equal(getStopCompletionReadiness({
    ...base,cleaningDone:true,savedPhoto:true,compressorInstalled:true,compressorProofReady:true
  }).canComplete,true);
});

test("banknotes are a visible completion requirement even after every other check passes", () => {
  const otherwiseReady = {...base, cleaningDone:true, savedPhoto:true, banknoteRequired:true};
  const missing = getStopCompletionReadiness({...otherwiseReady, banknoteReady:false});
  assert.equal(missing.canComplete,false);
  assert.equal(missing.remainingCount,1);
  assert.equal(missing.next?.kind,"banknote-topup");
  assert.equal(missing.next?.anchor,"banknote-topup");
  assert.equal(getStopCompletionReadiness(otherwiseReady).canComplete,false);
  const ready = getStopCompletionReadiness({...otherwiseReady, banknoteReady:true});
  assert.equal(ready.canComplete,true);
  assert.equal(ready.remainingCount,0);
  assert.equal(ready.steps.find(step=>step.kind==="banknote-topup")?.done,true);
  assert.equal(getStopCompletionReadiness({...otherwiseReady, banknoteReady:true, submitting:true}).canComplete,false);
});

test("operator UI offers action links, accessible progress, and keeps quantity auto-save unchanged",()=>{
  const stop = readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
  const card = readFileSync("src/components/operator/StopCompletionReadinessCard.tsx","utf8");
  assert.ok(stop.includes("const stopReadiness = getStopCompletionReadiness({"));
  assert.match(stop, /const canSubmitStop = stopReadiness\.canComplete && Boolean\(banknoteTopup\) && !stopData\.banknoteTopupUnavailable;/);
  assert.match(stop, /if \(!banknoteTopup \|\| stopData\.banknoteTopupUnavailable\)/);
  assert.match(stop, /onClick=\{handleCompleteStop\} disabled=\{!canSubmitStop\}/);
  assert.match(stop, /banknoteRequired: true,\s*banknoteReady: Boolean\(banknoteTopup\) && !stopData\.banknoteTopupUnavailable/);
  assert.ok(stop.includes('href="#banknote-topup"'));
  assert.ok(stop.includes("تسجيل أوراق الفكة إلزامي قبل إنهاء زيارة الماكينة"));
  assert.ok(card.includes('"banknote-topup":'));
  assert.ok(stop.includes("<StopCompletionReadinessCard"));
  assert.ok(stop.includes('id="refill-proof"'));
  assert.ok(stop.includes('id="cleaning-checklist"'));
  assert.ok(stop.includes('stopReadiness.next.kind === "cleaning"'));
  assert.ok(stop.includes("onClick={handleCompleteStop}"));
  assert.ok(stop.includes('mode: "operator_declaration"'));
  assert.ok(stop.includes("const actualFilledLines = stopData.refillItems.map"));
  assert.ok(card.includes('aria-labelledby="stop-ready-title"'));
  assert.ok(card.includes('aria-live="polite"'));
  assert.ok(card.includes('href={`#${step.anchor}`}'));
  assert.ok(card.includes("selectedPhoto && !savedPhoto"));
  assert.ok(card.includes("لا يلزم فحص XY منفصل"));
  assert.ok(card.includes("onOpenCleaning"));
});

test("operator readiness contains no new network or inventory mutations",()=>{
  for(const file of ["src/lib/operator-stop-readiness.ts","src/components/operator/StopCompletionReadinessCard.tsx"]){
    const src=readFileSync(file,"utf8");
    assert.doesNotMatch(src,/\bfetch\(|\.rpc\(|\.insert\(|\.update\(|\.delete\(|\.upsert\(/);
  }
});

test("photo review progress uses the same completion gate and links to the unresolved inspection",()=>{
 const ready={...base,cleaningDone:true,savedPhoto:true,photoReviewRequired:true,finalMachineReviewRequired:true,finalMachineReviewReady:true};
 const pending=getStopCompletionReadiness({...ready,photoReviewReady:false,photoReviewWorking:true});
 assert.equal(pending.canComplete,false);assert.equal(pending.busy,true);assert.equal(pending.next?.anchor,"machine-photo-inspector");
 const review=getStopCompletionReadiness({...ready,photoReviewReady:false,photoReviewWorking:false});
 assert.equal(review.canComplete,false);assert.equal(review.busy,false);assert.equal(review.remainingCount,1);
 assert.equal(getStopCompletionReadiness({...ready,photoReviewReady:true,photoReviewWorking:false}).canComplete,true);
 assert.equal(getStopCompletionReadiness({...ready,photoReviewReady:true,photoReviewWorking:true}).canComplete,false);
 assert.equal(getStopCompletionReadiness({...ready,photoReviewReady:true,finalMachineReviewReady:false}).canComplete,false);
});


test("every personal check is required; no automatic AI result or technical exception can waive it",()=>{
 const required={...base,cleaningDone:true,savedPhoto:true,finalMachineReviewRequired:true,finalMachineReviewReady:true,operatorSelfReviewRequired:true};
 assert.equal(getStopCompletionReadiness({...required,operatorSelfReviewReady:false}).canComplete,false);
 assert.equal(getStopCompletionReadiness({...required,operatorSelfReviewReady:true}).canComplete,true);
 assert.equal(operatorSelfReviewComplete([...OPERATOR_SELF_REVIEW_CHECKS]),true);
 for(const value of [null,true,{},[],["products","quantities","machine_screen"],["products","quantities","machine_screen","proof_photo"],["products","products","machine_screen","proof_photo"],[...OPERATOR_SELF_REVIEW_CHECKS,"extra"]])assert.equal(operatorSelfReviewComplete(value),false);
 const page=readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
 const api=readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/route.ts","utf8");
 const actions=readFileSync("src/lib/operator-actions.ts","utf8");
 assert.doesNotMatch(page,/RoutePhotoInspector|photoReviewState/);
 assert.match(page,/selfReview\?\.key===selfReviewKey/);
 assert.match(page,/manualReview: selfReviewChecks/);
 assert.match(page,/accountability:tr\(/);
 assert.match(page, /<summary\b[^>]*>\{tr\("Accountability and deductions","المسؤولية والخصومات"\)\}<\/summary>/);
 assert.match(page,/عدم مطابقة الأصناف أو النكهات أو الكميات أو الأسعار بعد تأكيد المراجعة/);
 assert.match(page,/بعد مراجعة الإدارة واعتمادها/);
 assert.match(page,/الخطأ التقني في XY وحده لا يُعد سبباً للخصم/);
 assert.ok(OPERATOR_SELF_REVIEW_CHECKS.includes("accountability"));
 assert.match(api,/manualReview: payload.manualReview/);
 assert.match(actions,/!isRouteStopDoneStatus\(stop.status\) && !operatorSelfReviewComplete\(manualReview\)/);
 assert.ok(actions.indexOf("OPERATOR_SELF_REVIEW_REQUIRED")<actions.indexOf('"snacky_commit_route_stop_inventory_v1"',actions.indexOf("export async function completeStop")));

 assert.match(actions,/operator_self_review:/);
 assert.match(actions,/source: "operator_declaration", automatic_inspection: false/);
});


test("normal operator completion requires personal review, not mandatory XY readback",()=>{
 const personal={...base,cleaningDone:true,savedPhoto:true,operatorSelfReviewRequired:true,operatorSelfReviewReady:true};
 const ready=getStopCompletionReadiness(personal);
 assert.equal(ready.canComplete,true);
 assert.ok(!ready.steps.some(step=>step.kind==="final-machine-review"));
 assert.equal(getStopCompletionReadiness({...personal,operatorSelfReviewReady:false}).canComplete,false);
 const page=readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
 assert.doesNotMatch(page,/<FinalMachineReview\b|finalMachineReviewRequired:\s*true|finalReviewDecision/);
 assert.match(page,/mode: "operator_declaration",\s*manualReview: selfReviewChecks/);
 assert.match(page,/operatorSelfReviewReady: selfReviewReady && !selectionEditsPending/);
 assert.match(page,/if \(selections.length\)/);
 const api=readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/quantity-confirmation/route.ts","utf8");
 assert.match(api,/mode === "operator_declaration" && !operatorSelfReviewComplete\(payload.manualReview\)/);
 assert.match(api,/mode==="review_exception" \|\| mode==="operator_declaration"\)\?\{auto_sync_eligible:false\}/);
 assert.match(api,/snacky_xy_zero_fill_conflicts_v1/);
});


test("failed local XY replacements can be recovered without blocking unrelated review checks",()=>{
 const page=readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
 const editor=readFileSync("src/components/operator/MachineStockQuickEditor.tsx","utf8");
 assert.ok(page.includes('selectionProductIds[code] !== slot.productId'));
 assert.ok(page.includes('if (selectionEditsPending)'));
 assert.ok(page.includes('operatorSelfReviewReady: selfReviewReady && !selectionEditsPending'));
 assert.ok(page.includes('selectionSaveInFlight.current.has(slotCode)'));
 assert.ok(page.includes('onDiscardSelection={discardSelectionDraft}'));
 assert.ok(page.includes('This does not undo any already submitted XY command.'));
 assert.ok(!page.includes('disabled={submitting||finalPhotoSaving||selectionEditsPending'));
 assert.ok(editor.includes('actualReplacementCodes.has(slot.slotCode)'));
 assert.ok(editor.includes('onClick={() => onDiscardSelection(slot.slotCode)}'));
 assert.ok(editor.includes('grid-cols-1 items-start'));
});


test("14 picked units cannot become a physical refill without an explicit matching declaration",()=>{
 const required=["nacho","water"]; const filled=[{productId:"nacho",quantity:14},{productId:"water",quantity:0}];
 for(const invalid of [undefined,{}, {nacho:14},{nacho:7,water:0},{nacho:"14",water:0},{nacho:14,water:false}]) assert.equal(physicalRefillConfirmationComplete(required,filled,invalid),false);
 assert.equal(physicalRefillConfirmationComplete(required,filled,{nacho:14,water:0}),true);
 assert.equal(physicalRefillConfirmationComplete(required,[{productId:"nacho",quantity:0},{productId:"water",quantity:0}],{nacho:0,water:0}),true);
 assert.equal(physicalRefillConfirmationComplete(required,[filled[1]],{water:0}),false);
 assert.equal(physicalRefillConfirmationComplete(required,[...filled,filled[0]],{nacho:14,water:0}),false);
 assert.equal(physicalRefillConfirmationComplete([],[],undefined),true);
 const ready={...base,cleaningDone:true,savedPhoto:true,refillConfirmationRequired:true};
 assert.equal(getStopCompletionReadiness(ready).next.kind,"refill-confirmation");
 assert.equal(getStopCompletionReadiness(ready).canComplete,false);
 assert.equal(getStopCompletionReadiness({...ready,refillConfirmationReady:true}).canComplete,true);
});
test("physical refill declarations survive drafts, invalidate on edits and are checked on the server",()=>{
 const page=readFileSync("src/app/operator/routes/[id]/stops/[stopId]/page.tsx","utf8");
 const api=readFileSync("src/app/api/operator/routes/[id]/stops/[stopId]/route.ts","utf8");
 const actions=readFileSync("src/lib/operator-actions.ts","utf8");
 assert.ok(page.includes("draft.confirmedRefillProducts ?? {}"));
 assert.ok(page.includes("invalidateRefillConfirmation(item.productId)"));
 assert.ok(page.includes("if (!refillConfirmationsReady)"));
 assert.ok(page.includes("physicalRefillConfirmations: confirmedRefillProducts"));
 assert.ok(page.includes("Did not fill (0)"));
 assert.ok(page.includes('actualQty>xyProductCapacity'));
 assert.ok(api.includes("item.assignedQty > 0 || Number(item.pickedForStopQty ?? 0) > 0"));
 assert.ok(actions.includes("physicalRefillConfirmationComplete(requiredIds,normalizedFilledItems,physicalRefillConfirmations)"));
 assert.ok(actions.indexOf('code:"PHYSICAL_REFILL_CONFIRMATION_REQUIRED"')<actions.indexOf('"snacky_commit_route_stop_inventory_v1"',actions.indexOf("export async function completeStop")));
});
