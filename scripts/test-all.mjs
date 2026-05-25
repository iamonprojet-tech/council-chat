#!/usr/bin/env node
// Brief 2 v0.92.0 — Runner test:all qui lance chaque suite dans un process
// séparé pour éviter la pollution d'état (process.env / DB / modules cache)
// entre les suites.
//
// Usage : npm run test:all
//
// Exit code = somme des fails sur toutes les suites. 0 = tout green.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const SUITES = [
  { name: "jobs", pattern: "src/server/jobs/*.test.ts" },
  { name: "workflows", pattern: "src/server/workflows/*.test.ts" },
  { name: "gateway", pattern: "src/server/mcp/gateway/*.test.ts" },
  { name: "connectors", pattern: "src/server/connectors/*.test.ts" },
  { name: "web", pattern: "src/web/lib/*.test.ts" },
];

let totalPass = 0;
let totalFail = 0;
const failed = [];

for (const s of SUITES) {
  console.log(`\n=== ${s.name} ===`);
  const r = spawnSync("node", ["--test", ...expandGlob(s.pattern)], {
    stdio: "inherit",
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  if (r.status === 0) {
    totalPass++;
    console.log(`✓ ${s.name} OK`);
  } else {
    totalFail++;
    failed.push(s.name);
    console.log(`✗ ${s.name} FAILED (exit=${r.status})`);
  }
}

console.log(`\n=== test:all summary ===`);
console.log(`suites ok    : ${totalPass}/${SUITES.length}`);
console.log(`suites fail  : ${totalFail}`);
if (failed.length > 0) console.log(`failed       : ${failed.join(", ")}`);
process.exit(totalFail > 0 ? 1 : 0);

function expandGlob(pattern) {
  // Glob simple: lit le dossier et garde les fichiers matchant *.test.ts
  const path = pattern.split("/").slice(0, -1).join("/");
  const file = pattern.split("/").pop();
  const re = new RegExp("^" + file.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$");
  let entries = [];
  try {
    entries = readdirSync(path);
  } catch {
    return [];
  }
  return entries.filter((f) => re.test(f)).map((f) => `${path}/${f}`);
}
