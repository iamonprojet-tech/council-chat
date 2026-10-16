// Messages d'erreur des IA : français simple, une action à faire, jamais la
// sortie brute du fournisseur (URL, identifiants de requête, stderr).
import assert from "node:assert/strict";
import { test } from "node:test";

import { CliNotFoundError, CliTimeoutError } from "./process.ts";
import { cliMissingDetail, explainConnectorError, pauseDetectedNote, pausedUntilNote } from "./user_messages.ts";

const claude = { id: "claude", displayName: "Claude", kind: "cli" };
const deepseek = { id: "deepseek_api", displayName: "DeepSeek", kind: "http" };

test("CLI absent : dire d'installer le CLI, sans jargon PATH", () => {
  const msg = explainConnectorError(claude, new CliNotFoundError("claude"));
  assert.match(msg, /Claude n'est pas installé/);
  assert.match(msg, /installez le CLI `claude`/);
  assert.doesNotMatch(msg, /PATH|Commande introuvable/);
});

test("Claude déconnecté : dire de lancer `claude auth login`", () => {
  const msg = explainConnectorError(claude, new Error("claude: Not logged in · Please run /login"));
  assert.match(msg, /Claude n'est pas connecté à votre compte/);
  assert.match(msg, /`claude auth login`/);
});

test("commande de connexion propre à chaque CLI", () => {
  const auth = new Error("401 unauthorized");
  assert.match(explainConnectorError({ id: "codex", displayName: "Codex", kind: "cli" }, auth), /`codex login`.*Réglages/);
  assert.match(explainConnectorError({ id: "kimi", displayName: "Kimi", kind: "cli" }, auth), /`kimi login`/);
  assert.match(explainConnectorError({ id: "grok_api", displayName: "Grok", kind: "cli" }, auth), /`grok login --device-code`/);
  assert.match(explainConnectorError({ id: "gemini", displayName: "Gemini (Antigravity)", kind: "cli" }, auth), /lancez `agy` \(sans rien ajouter\)/);
});

test("clé API refusée (401) : dire de remplacer la clé", () => {
  const msg = explainConnectorError(deepseek, new Error('OpenAI-compat API (https://api.example/v1) a répondu 401: {"id":"req_123"}'));
  assert.match(msg, /DeepSeek refuse la clé API/);
  assert.doesNotMatch(msg, /https:|req_123/);
});

test("accès interdit (403) : vérifier les droits, sans déclarer la clé invalide", () => {
  const msg = explainConnectorError(deepseek, new Error('OpenAI-compat API (https://api.example/v1) a répondu 403: permission denied for this model {"id":"req_123"}'));
  assert.match(msg, /DeepSeek refuse l'accès/);
  assert.match(msg, /droits/);
  assert.doesNotMatch(msg, /remplacez|clé valide|https:|req_123/);
});

test("délai dépassé : dire de réessayer", () => {
  assert.match(explainConnectorError(claude, new CliTimeoutError("claude", 120_000)), /Claude n'a pas répondu à temps/);
});

test("quota atteint : dire d'attendre", () => {
  assert.match(explainConnectorError(deepseek, new Error("HTTP 429 retriable")), /limite d'utilisation/);
});

test("erreur inconnue : consigne d'abord, détail technique borné ensuite", () => {
  const msg = explainConnectorError(claude, new Error(`claude a échoué (code 1) : ${"x".repeat(500)}`));
  assert.match(msg, /^Claude a renvoyé une erreur\. Réessayez.*« Tester ».*Détail technique : claude a échoué \(code 1\)/);
  assert.ok(msg.length < 400);
});

test("détail de santé d'un CLI absent", () => {
  const detail = cliMissingDetail("Kimi", "kimi");
  assert.match(detail, /Kimi n'est pas installé sur la machine qui héberge boby/);
  assert.match(detail, /`kimi`/);
});

test("pause : la raison en clair, le code seulement en détail technique ; l'heure en « 16 h 53 »", () => {
  const note = pauseDetectedNote("Claude", "login-wall");
  assert.equal(note, "Claude est en pause : reconnexion nécessaire, sans nouvelle tentative automatique. Détail technique : login-wall");
  assert.equal(note.indexOf("login-wall"), note.indexOf("Détail technique : ") + "Détail technique : ".length);
  for (const r of ["captcha", "rate-limit", "blocked"] as const) assert.doesNotMatch(pauseDetectedNote("Kimi", r).split(" Détail technique : ")[0]!, /captcha|rate-limit|blocked/u);
  assert.equal(pausedUntilNote("Claude", new Date(2026, 9, 15, 16, 53, 7).getTime()), "Claude est en pause jusqu'à 16 h 53.");
  assert.equal(pausedUntilNote("Claude", new Date(2026, 9, 15, 9, 5).getTime()), "Claude est en pause jusqu'à 9 h 05.");
});

test("« n'est pas authentifié » (Codex) est reconnu comme une déconnexion, avec l'action", () => {
  const m = explainConnectorError({ id: "codex", displayName: "Codex", kind: "cli" }, new Error("Codex n'est pas authentifié côté serveur."));
  assert.match(m, /n'est pas connecté à votre compte/);
});
