import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));

test("Retired Vercel hosting cannot deploy or schedule duplicate cron work", () => {
  assert.deepEqual(config.git.deploymentEnabled, {"*": false});
  assert.equal(Object.hasOwn(config, "crons"), false);
  assert.equal(Object.hasOwn(config, "regions"), false);
  assert.match(config.ignoreCommand, /vercel-build-gate/);
});
