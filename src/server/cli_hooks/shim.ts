// Spec 008 — shim exécuté par le CLI à chaque frontière de hook.
//
// Un hook `command` est un shell enfant du CLI : il hérite de son env, d'où
// BOBY_HOOK_SOCK / BOBY_HOOK_RUN / BOBY_HOOK_TOKEN. Le shim lit le JSON du hook
// sur stdin, écrit UNE ligne NDJSON `{ v:1, run_id, token, hook }` sur le socket
// Unix du pont, relaie la réponse du serveur sur stdout octet pour octet et sort
// toujours en 0.
//
// Robustesse (spec §Constraints) :
//   - observabilité = fail-open : pont absent/muet/qui rejette la trame → stdout
//     vide (= « allow » pour le CLI), exit 0 ;
//   - `--enforce` = fail-closed sur PreToolUse uniquement : pont injoignable OU
//     trame rejetée (`{ boby_rejected: true, reason }`, jamais relayée au CLI) →
//     `permissionDecision: "deny"` motivé ; les autres événements restent muets ;
//   - 5 s max par hook ; `--status` (statusLine) imprime `ctx NNk/NNNk (P %)`
//     immédiatement puis envoie la trame sans attendre (1,5 s max).
//
// Écrit en CommonJS autonome (aucune dépendance, aucun import de boby) : il
// tourne avec le Node de l'hôte (`process.execPath` du serveur) ou celui de
// l'image de cage (`node:22-bookworm-slim`, cf. deploy/sandbox/Dockerfile.agent-claude).

import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SHIM_FILENAME = "shim.cjs";

/** Délais par défaut (ms) ; `BOBY_HOOK_SHIM_TIMEOUT_MS` ne sert qu'aux tests (borné 100..5000). */
export const SHIM_MAX_WAIT_MS = 5000;
export const SHIM_STATUS_WAIT_MS = 1500;

export const SHIM_SOURCE = String.raw`#!/usr/bin/env node
"use strict";
// boby — shim hooks CLI (spec 008). Généré par run ; ne pas éditer.
var net = require("node:net");
var STDIN_CAP = 1024 * 1024;
var argv = process.argv.slice(2);
var statusMode = argv.indexOf("--status") !== -1;
var enforce = argv.indexOf("--enforce") !== -1;
var maxWait = boundedWait(process.env.BOBY_HOOK_SHIM_TIMEOUT_MS, ${SHIM_MAX_WAIT_MS});
var statusWait = Math.min(maxWait, ${SHIM_STATUS_WAIT_MS});
var sock = process.env.BOBY_HOOK_SOCK || "";
var runId = process.env.BOBY_HOOK_RUN || "";
var token = process.env.BOBY_HOOK_TOKEN || "";

function boundedWait(raw, fallback) {
  var n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(100, Math.min(5000, Math.floor(n)));
}
function out(text) {
  try { process.stdout.write(text); } catch (e) { /* stdout fermé */ }
}
function exit0() {
  process.exitCode = 0;
  setTimeout(function () { process.exit(0); }, 0);
}
function denyIfEnforce(hook, reason) {
  if (!enforce || statusMode) return;
  if (!hook || hook.hook_event_name !== "PreToolUse") return;
  out(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }) + "\n");
}
// Réponse de REJET du pont (trame invalide, run inconnu, erreur interne) : motif ou null.
function rejectedBy(line) {
  try {
    var r = JSON.parse(line);
    if (!r || typeof r !== "object" || r.boby_rejected !== true) return null;
    return typeof r.reason === "string" && r.reason ? r.reason : "trame rejetée";
  } catch (e) {
    return null;
  }
}
function kilo(n) { return String(Math.round(n / 1000)); }
function formatStatus(hook) {
  var cw = hook && typeof hook === "object" ? hook.context_window : null;
  if (!cw || typeof cw !== "object") return "ctx ?";
  var size = Number(cw.context_window_size);
  if (!Number.isFinite(size) || size <= 0) return "ctx ?";
  var used = NaN;
  var cu = cw.current_usage;
  if (cu && typeof cu === "object") {
    var a = Number(cu.input_tokens), b = Number(cu.cache_creation_input_tokens), c = Number(cu.cache_read_input_tokens);
    var sum = (Number.isFinite(a) ? a : 0) + (Number.isFinite(b) ? b : 0) + (Number.isFinite(c) ? c : 0);
    if (sum > 0) used = sum;
  }
  var pct = Number(cw.used_percentage);
  if (!Number.isFinite(used)) {
    if (!Number.isFinite(pct)) return "ctx ?";
    used = Math.round((pct / 100) * size);
  }
  if (!Number.isFinite(pct)) pct = (used / size) * 100;
  return "ctx " + kilo(used) + "k/" + kilo(size) + "k (" + Math.round(pct) + " %)";
}
function readStdin(cb) {
  var chunks = [];
  var size = 0;
  var done = false;
  function finish() {
    if (done) return;
    done = true;
    cb(Buffer.concat(chunks).toString("utf8"));
  }
  process.stdin.on("data", function (chunk) {
    if (size >= STDIN_CAP) return;
    chunks.push(chunk);
    size += chunk.length;
  });
  process.stdin.on("end", finish);
  process.stdin.on("error", finish);
  process.stdin.resume();
}

readStdin(function (raw) {
  var hook = null;
  try { hook = JSON.parse(raw); } catch (e) { hook = null; }
  if (hook !== null && (typeof hook !== "object" || Array.isArray(hook))) hook = null;
  if (statusMode) out(formatStatus(hook));
  if (hook === null) return exit0();
  if (!sock || !runId || !token) {
    denyIfEnforce(hook, "pont boby non configuré");
    return exit0();
  }
  if (statusMode) hook = Object.assign({}, hook, { hook_event_name: "Status" });
  var frame = JSON.stringify({ v: 1, run_id: runId, token: token, hook: hook }) + "\n";
  var settled = false;
  var buf = "";
  var client = null;
  function finish() {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try { if (client) client.destroy(); } catch (e) { /* déjà fermé */ }
    exit0();
  }
  function fail(reason) {
    if (settled) return;
    denyIfEnforce(hook, reason);
    finish();
  }
  var timer = setTimeout(function () { fail("pont boby injoignable (délai)"); }, statusMode ? statusWait : maxWait);
  try {
    client = net.createConnection(sock);
  } catch (e) {
    return fail("pont boby injoignable");
  }
  client.setEncoding("utf8");
  client.on("connect", function () {
    client.write(frame, function () { if (statusMode) finish(); });
  });
  client.on("data", function (d) {
    if (statusMode) return;
    buf += d;
    var nl = buf.indexOf("\n");
    if (nl === -1) return;
    var line = buf.slice(0, nl + 1);
    var rejected = rejectedBy(line);
    if (rejected !== null) return fail("pont boby : " + rejected);
    out(line);
    finish();
  });
  client.on("error", function () { fail("pont boby injoignable"); });
  client.on("close", function () { fail("pont boby fermé sans réponse"); });
});
`;

/**
 * Écrit `shim.cjs` (0555) dans `dir` et renvoie son chemin. Lisible par tous : il ne
 * contient aucun secret et l'agent UID 65532 de la cage RW doit pouvoir l'exécuter.
 */
export function writeShim(dir: string): string {
  const path = join(dir, SHIM_FILENAME);
  writeFileSync(path, SHIM_SOURCE, { mode: 0o555 });
  chmodSync(path, 0o555);
  return path;
}
