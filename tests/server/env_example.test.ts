// .env.example : modèle de configuration à jour, sans aucune valeur réelle.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve(import.meta.dirname, "../../.env.example"), "utf8");
const declared = new Map(
  source
    .split("\n")
    .map((line) => /^#?\s*([A-Z][A-Z0-9_]+)=(.*)$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => [match[1]!, match[2]!]),
);

test(".env.example déclare les variables réellement lues par le serveur", () => {
  for (const name of [
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_ALLOWED_CHAT_IDS",
    "TELEGRAM_ALLOWED_USER_IDS",
    "BOBY_GATEWAY_KEY",
    "FAL_KEY",
    "DEEPSEEK_API_KEY",
    "GLM_API_KEY",
    "OPENROUTER_API_KEY",
    "BOBY_DAILY_BUDGET_USD",
    "BOBY_LOCAL_VLLM_URL",
  ]) {
    assert.ok(declared.has(name), `${name} absent de .env.example`);
  }
});

test(".env.example ne déclare plus les variables retirées", () => {
  for (const name of ["OLLAMA_MODEL", "TIER2_ENABLED"]) {
    assert.equal(declared.has(name), false, `${name} encore présent`);
  }
});

test(".env.example ne contient ni adresse IP ni valeur de secret", () => {
  assert.doesNotMatch(source, /\b\d{1,3}(?:\.\d{1,3}){3}\b/);
  for (const [name, value] of declared) {
    if (/KEY|TOKEN|SECRET/.test(name)) assert.equal(value, "", `${name} doit rester vide`);
  }
});

test(".env.example ne pose aucune clé vide active (une valeur vide masquerait un alias)", () => {
  // fal_client.ts lit FAL_KEY ?? FAL_API_KEY : un « FAL_KEY= » actif copié dans
  // .env neutraliserait FAL_API_KEY. Les clés facultatives restent commentées.
  const active = source
    .split("\n")
    .map((line) => /^([A-Z][A-Z0-9_]+)=$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => match[1]!)
    .filter((name) => /KEY|TOKEN|SECRET|_IDS$|^R2_/.test(name));
  assert.deepEqual(active, []);
  assert.ok(declared.has("FAL_API_KEY"), "l'alias FAL_API_KEY doit être documenté");
});
