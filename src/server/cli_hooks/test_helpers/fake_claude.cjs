#!/usr/bin/env node
// Faux CLI `claude` pour les tests du pont hooks (spec 008). Aucun vrai claude.
//
// Comportement :
//   1. consigne argv et l'env BOBY_HOOK_* dans BOBY_FAKE_CLAUDE_RECORD (JSON) ;
//   2. si `--settings <fichier>` est présent, lit le fichier, prend la commande du
//      hook SessionStart et l'exécute comme le ferait le CLI (shell, payload sur
//      stdin, env hérité) — c'est ce qui prouve que le shim atteint le pont ;
//   3. vide stdin (le prompt), puis écrit comme le vrai CLI selon `--output-format` :
//      absent → texte brut (`ok`) ; `json` → UN objet `result` ; `stream-json` → événement
//      assistant + `result`. Un `result` JSON n'apparaît donc que si le site de spawn l'a
//      demandé (revue Codex PR #196, P2 : le faux CLI ne doit pas masquer un `--print` texte).
"use strict";
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

const argv = process.argv.slice(2);
const record = process.env.BOBY_FAKE_CLAUDE_RECORD;
const hookEnv = {};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("BOBY_HOOK_")) hookEnv[k] = v;
if (record) fs.writeFileSync(record, JSON.stringify({ argv, hookEnv }));

let settingsPath = null;
const i = argv.indexOf("--settings");
if (i !== -1 && argv[i + 1]) settingsPath = argv[i + 1];

const hookResults = [];
if (settingsPath) {
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  const run = (event, payload) => {
    const entry = settings.hooks[event][0].hooks[0];
    const r = spawnSync("/bin/sh", ["-c", entry.command], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: process.env,
      timeout: 15000,
    });
    hookResults.push({ event, status: r.status, stdout: r.stdout });
  };
  const sessionId = process.env.BOBY_FAKE_SESSION_ID || "sess-fake";
  run("SessionStart", { hook_event_name: "SessionStart", session_id: sessionId, source: "startup" });
  run("PreToolUse", { hook_event_name: "PreToolUse", session_id: sessionId, tool_name: "Write", tool_input: { file_path: "x" } });
  run("Stop", { hook_event_name: "Stop", session_id: sessionId, stop_hook_active: false });
  if (record) fs.writeFileSync(record, JSON.stringify({ argv, hookEnv, hookResults }));
}

try { fs.readFileSync(0); } catch { /* stdin fermé */ }
const sessionId = process.env.BOBY_FAKE_SESSION_ID || "sess-fake";
const f = argv.indexOf("--output-format");
const format = f !== -1 ? argv[f + 1] : "text";
const result = JSON.stringify({
  type: "result", subtype: "success", is_error: false, session_id: sessionId,
  total_cost_usd: Number(process.env.BOBY_FAKE_COST_USD || "0.0123"), num_turns: 1,
  usage: { input_tokens: 100, output_tokens: 20 }, result: "ok",
}) + "\n";
if (format === "stream-json") {
  process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] } }) + "\n");
  process.stdout.write(result);
} else if (format === "json") {
  process.stdout.write(result);
} else {
  process.stdout.write("ok\n");
}
process.exit(0);
