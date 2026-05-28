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
  // Session nuit 28-mai — workflows tests must run sequentially because they
  // share tools_registry + workflows DB tables. SQLite serialize les écritures
  // mais Node:test parallel fait DELETE+INSERT entrelacés qui cassent les
  // assertions. Les autres suites n'ont pas cette dette de state partagé.
  const args = ["--test"];
  // workflows + gateway tests share tools_registry + workflows DB tables :
  // SQLite serialize les écritures mais Node:test parallel cause des
  // entrelacements DELETE/INSERT qui cassent les assertions. Sequential pour
  // ces 2 suites uniquement.
  if (s.name === "workflows" || s.name === "gateway") args.push("--test-concurrency=1");
  args.push(...expandGlob(s.pattern));
  const r = spawnSync("node", args, {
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
  // `file` provient des SUITES literals définis en haut du fichier (constantes
  // hardcodées), jamais d'input externe. Pas de surface ReDoS exploitable.
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  const re = new RegExp("^" + file.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$");
  let entries = [];
  try {
    entries = readdirSync(path);
  } catch {
    return [];
  }
  return entries.filter((f) => re.test(f)).map((f) => `${path}/${f}`);
}
