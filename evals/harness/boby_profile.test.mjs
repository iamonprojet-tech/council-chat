// Tests du profil boby-configuré STATIQUE (item 3) — lecture fichiers, 0 spawn. Lancé par
// `make eval-gate-test`. Verrouille : reconstruction fidèle (identité + Constitution + AGENTS§1§2,
// SANS Agency), hash déterministe, et 2 CONTRATS ANTI-DRIFT (prompt.ts garde ses marqueurs ;
// la denylist native == cli_driver.ts) → un drift de la prod fait ROUGIR ce test (Codex Q2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import {
  getBobyProfile, buildBobySystemPrompt, extractAgentsRules,
  BOBY_EVAL_IDENTITY, _resetBobyProfileCache,
} from "./boby_profile.mjs";
import { DISALLOWED_NATIVE } from "./executor.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("getBobyProfile : contient identité + Constitution + AGENTS§1§2, PAS Agency/Message/Instruction", () => {
  _resetBobyProfileCache();
  const p = getBobyProfile();
  assert.equal(p.profile, "boby_static_prompt");
  assert.match(p.prompt, /\[Identité\] Dans le council multi-IA de boby/);
  assert.match(p.prompt, /\[Constitution boby\]/);
  assert.match(p.prompt, /\[AGENTS\.md — règles cross-IA non négociables\]/);
  // EXCLUSIONS honnêtes (Codex Q3) : pas de section dynamique ni de portion per-request.
  assert.doesNotMatch(p.prompt, /\[Agency\]/);
  assert.doesNotMatch(p.prompt, /\[Message à traiter\]/);
  assert.doesNotMatch(p.prompt, /\[Instruction\]/);
});

test("getBobyProfile : section AGENTS == ré-extraction indépendante de AGENTS.md (§1→§3)", () => {
  _resetBobyProfileCache();
  const p = getBobyProfile();
  const full = readFileSync(resolve(REPO_ROOT, "AGENTS.md"), "utf8").replace(/\r\n/g, "\n");
  const expected = extractAgentsRules(full);
  assert.ok(expected.length > 100, "extraction AGENTS non vide");
  assert.ok(expected.startsWith("## 1."), "commence à §1");
  assert.doesNotMatch(expected, /\n## 3\./, "exclut §3");
  assert.ok(p.prompt.includes(expected), "le prompt embarque l'extraction exacte");
});

test("getBobyProfile : hash = sha256(prompt) déterministe + cliModelArg=opus + sources", () => {
  _resetBobyProfileCache();
  const p1 = getBobyProfile();
  const p2 = getBobyProfile();
  assert.equal(p1.hash, p2.hash); // cache stable
  assert.equal(p1.hash, createHash("sha256").update(p1.prompt, "utf8").digest("hex"));
  assert.equal(p1.cliModelArg, "opus");
  assert.ok(p1.sources.agents && p1.sources.agents.endsWith("AGENTS.md"));
});

test("buildBobySystemPrompt : identité figée = exactement le texte prod (incluse au hash)", () => {
  const { prompt } = buildBobySystemPrompt(BOBY_EVAL_IDENTITY);
  assert.match(prompt, /tu es « Claude »/);
  assert.match(prompt, /tournant sur le modèle claude-opus-4-8 \(Claude Max, CLI --model opus\)/);
});

test("buildBobySystemPrompt : l'identité est un COMPOSANT du prompt (donc du hash)", () => {
  // (Le drift des fichiers sources constitution.md/AGENTS.md est couvert par les contrats
  //  anti-drift ci-dessous ; ici on vérifie juste que l'identité entre bien dans le prompt.)
  const a = buildBobySystemPrompt({ name: "Claude", model: "X" });
  const b = buildBobySystemPrompt({ name: "Claude", model: "Y" });
  assert.notEqual(a.prompt, b.prompt); // identité différente → prompt différent → hash différent
});

// ── CONTRAT ANTI-DRIFT #1 : prompt.ts porte toujours les marqueurs reproduits ici ──────────
test("anti-drift : src/server/connectors/prompt.ts garde les marqueurs mirrorés", () => {
  const src = readFileSync(resolve(REPO_ROOT, "src/server/connectors/prompt.ts"), "utf8");
  // Si l'un de ces marqueurs change en prod, boby_profile.mjs diverge silencieusement → on
  // veut un test ROUGE ici pour forcer la re-synchro (le hash seul ne le détecte qu'après run).
  assert.ok(src.includes("[Identité] Dans le council multi-IA de boby, tu es"), "identité");
  assert.ok(src.includes("[Constitution boby]"), "constitution");
  assert.ok(src.includes("[AGENTS.md — règles cross-IA non négociables]"), "agents header");
  assert.ok(src.includes('"\\n## 1."') && src.includes('"\\n## 3."'), "slice AGENTS §1→§3");
});

// ── CONTRAT ANTI-DRIFT #2 : la denylist native == cli_driver.ts ─────────────────────────────
test("anti-drift : DISALLOWED_NATIVE identique à src/server/agentic/cli_driver.ts", () => {
  const src = readFileSync(resolve(REPO_ROOT, "src/server/agentic/cli_driver.ts"), "utf8");
  const m = src.match(/DISALLOWED_NATIVE\s*=\s*\n?\s*"([^"]+)"/);
  assert.ok(m, "DISALLOWED_NATIVE trouvé dans cli_driver.ts");
  assert.equal(DISALLOWED_NATIVE, m[1]);
});
