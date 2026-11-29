import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync("src/app/routes/page.tsx", "utf8");
const operator = fs.readFileSync("src/app/operator/routes/page.tsx", "utf8");
const operatorHome = fs.readFileSync("src/app/operator/page.tsx", "utf8");
const card = fs.readFileSync("src/components/operator/OwnerQaRouteCard.tsx", "utf8");
const qaPage = fs.readFileSync("src/app/operator/routes/qa-real/page.tsx", "utf8");

test("test route is absent from the real Routes page", () => {
  assert.doesNotMatch(main, /<OwnerQaRouteCard locale=\{locale\} \/>/);
  assert.match(main, /<PageHeader/);
});

test("test route is absent from the operator route list and home", () => {
  assert.doesNotMatch(operator, /<OwnerQaRouteCard locale=\{locale\} \/>/);
  assert.doesNotMatch(operatorHome, /<OwnerQaRouteCard locale=\{locale\} \/>/);
});

test("retired QA fixture is gated and remains read-only", () => {
  assert.match(card, /href="\/operator\/routes\/qa-real"/);
  assert.match(card, /Test Route — HT Mall & Khalij University/);
  assert.match(card, /SAFE TEST · NO WRITES/);
  assert.match(card, /Do not pass this off as an active database route/);
  assert.match(qaPage, /SNACKY_ENABLE_QA_LAB/);
  assert.match(qaPage, /hasRole\(profile, "owner"\)/);
  assert.doesNotMatch(card, /onClick|\bfetch\(|storage\.from|\.insert\(|\.update\(/);
});
