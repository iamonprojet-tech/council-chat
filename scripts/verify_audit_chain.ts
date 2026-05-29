// scripts/verify_audit_chain.ts — vérifie l'intégrité de la chaîne hash SHA-256
// sur audit_events.
//
// Pour chaque event, recalcule event_hash = SHA256(prev_hash + id + ts + kind +
// actor + payload_json) et compare au stocké. Toute divergence = tampering ou
// insert hors-séquence.
//
// Usage : node scripts/verify_audit_chain.ts
// Exit 0 si chain ok, 1 si rupture détectée.

import { createHash } from "node:crypto";
import { db } from "../src/server/db.ts";

interface Row {
  id: string;
  ts: string;
  kind: string;
  actor: string;
  payload_json: string;
  prev_event_id: string | null;
  prev_event_hash: string | null;
  event_hash: string | null;
}

const rows = db
  .prepare(
    "SELECT id, ts, kind, actor, payload_json, prev_event_id, prev_event_hash, event_hash FROM audit_events ORDER BY rowid ASC",
  )
  .all() as Row[];

let prevHash = "";
let prevId: string | null = null;
let breaks = 0;
let unhashed = 0;
let ok = 0;

for (const r of rows) {
  if (r.event_hash === null) {
    // Event créé avant le hash chain (rétro-compat). On les compte mais on
    // ne casse pas la verification — ils sont juste "non garantis".
    unhashed++;
    continue;
  }
  const expected = createHash("sha256")
    .update(prevHash + r.id + r.ts + r.kind + r.actor + r.payload_json)
    .digest("hex");
  if (expected !== r.event_hash) {
    console.log(
      `BREAK at id=${r.id.slice(0, 8)}... (ts=${r.ts}, kind=${r.kind}). expected=${expected.slice(0, 16)}... got=${r.event_hash.slice(0, 16)}...`,
    );
    breaks++;
  } else {
    ok++;
  }
  if (r.prev_event_id !== prevId && prevId !== null) {
    console.log(`PREV_ID MISMATCH at id=${r.id.slice(0, 8)}... — prev_event_id=${r.prev_event_id} but actual prev=${prevId}`);
    breaks++;
  }
  prevHash = r.event_hash;
  prevId = r.id;
}

console.log(`\n=== Audit chain verification ===`);
console.log(`Total events  : ${rows.length}`);
console.log(`Hashed ok     : ${ok}`);
console.log(`Unhashed      : ${unhashed} (legacy, pre-H4 hardening)`);
console.log(`Breaks        : ${breaks}`);

if (breaks > 0) {
  console.error(`\nFAIL: ${breaks} chain integrity violation(s) detected.`);
  process.exit(1);
}
console.log(`\nOK: audit chain integrity verified.`);
process.exit(0);
