import test from "node:test";
import assert from "node:assert/strict";
import { indexMachineLanes, findMachineLanes } from "../src/lib/machine-lane-search.ts";
import { groupMachineLayoutRows } from "../src/lib/xy-machine-layout-groups.ts";

const lane = (slotCode, fields = {}) => ({
  slotCode, productName:"X!R Zero", productId:"x", vmsProductId:"42",
  sourceState:"live", capacity:8, currentQty:0, ...fields,
});
const catalog = new Map([
  ["x", {name:"X!R Zero", barcode:"012345678", sku:"DR-11"}],
  ["g", {name:"GoOn Energy", barcode:"098765432"}],
]);
const index = (slots, hidden=[], drafts={}, statuses={}) =>
  indexMachineLanes(groupMachineLayoutRows(slots), hidden, catalog, drafts, statuses);
const codes = (rows, query) => findMachineLanes(rows,query).map(lane => lane.code);

test("an exact lane search keeps vendor identity and physical shelf numbering", () => {
  const rows = index(["001","011","012","046"].map(code=>lane(code)));
  for (const query of ["11","011","٠١١","۰۱۱"]) assert.deepEqual(codes(rows,query),["011"]);
  assert.deepEqual(codes(rows,"1"),["001"]);
  assert.equal(findMachineLanes(rows,"46")[0].row,5);
  assert.deepEqual(codes(rows,"010"),[]);
  assert.deepEqual(codes(rows," "),[]);
  assert.deepEqual(codes(rows,"!!"),[]);
  assert.deepEqual(codes(index([lane("11")]),"011"),["11"]);
});

test("never jump to duplicate, missing, hidden or unassigned lanes", () => {
  const rows = index([lane("001"),lane("1"),lane("002"),lane("003",{capacity:0}),
    lane("004",{sourceState:"unverified"}),lane("005",{vmsProductId:"0"}),lane("006"),lane("VMS-01")],
    [{slot_code:"2"}]);
  assert.deepEqual(codes(rows,"xir"),["006"]);
  assert.deepEqual(codes(rows,"1"),[]);
  assert.deepEqual(codes(rows,"2"),[]);
});

test("current and replacement names stay distinct and search changes no drafts", () => {
  const drafts={"001":"g"};
  const statuses={"011":{status:"pending",requested:{productId:"g"}}};
  const slots=[lane("001"),lane("011"),lane("012")];
  const before=structuredClone({slots,drafts,statuses});
  const rows=index(slots,[],drafts,statuses);
  for (const query of ["XIR zero","اكس اير زيرو","٠١٢٣٤٥٦٧٨","DR-11"]) {
    assert.deepEqual(codes(rows,query),["001","011","012"]);
  }
  assert.deepEqual(codes(rows,"جو اون"),["001","011"]);
  assert.deepEqual(codes(rows,"098765432"),["001","011"]);
  assert.deepEqual(codes(rows,"GoOn Zero"),[]);
  assert.equal(rows[1].replacement,"GoOn Energy");
  assert.deepEqual({slots,drafts,statuses},before);
});
