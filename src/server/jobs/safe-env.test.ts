// Brief 1 v0.89.4 — tests whitelist env safeAgentEnv.
// Goal: vérifier qu'aucun secret boby ne fuit aux agents spawnés.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { safeAgentEnv, detectAgentProfile } from "./safe-env.ts";

// On injecte de faux secrets dans process.env pour vérifier qu'ils ne
// passent jamais le filtre.
const FAKE_SECRETS = {
  BOBY_GATEWAY_KEY: "secret-gateway-key-DO-NOT-LEAK",
  BOBY_DB_PATH: "/data/private/boby.sqlite",
  DOPPLER_TOKEN: "dp.st.XXXXXXXX",
  OPENROUTER_API_KEY: "sk-or-v1-DO-NOT-LEAK",
  COMPOSIO_API_KEY: "ck_DO-NOT-LEAK",
  PERPLEXITY_API_KEY: "pplx-DO-NOT-LEAK",
  TAVILY_API_KEY: "tvly-DO-NOT-LEAK",
  TELEGRAM_BOT_TOKEN: "12345:DO-NOT-LEAK",
  FAL_KEY: "fal-DO-NOT-LEAK",
  // Variables propres aux profils — DOIVENT passer pour leur profil.
  ANTHROPIC_API_KEY: "sk-ant-test",
  CLAUDE_DEBUG: "1",
  OPENAI_API_KEY: "sk-openai-test",
  CODEX_CONFIG: "/tmp/codex",
  GEMINI_PROJECT: "test-proj",
  GOOGLE_APPLICATION_CREDENTIALS: "/tmp/gcp.json",
  KIMI_HOME: "/home/test/.kimi",
  MOONSHOT_API_KEY: "sk-moonshot-test",
};

const restorer: Array<[string, string | undefined]> = [];

before(() => {
  for (const [k, v] of Object.entries(FAKE_SECRETS)) {
    restorer.push([k, process.env[k]]);
    process.env[k] = v;
  }
});

after(() => {
  for (const [k, old] of restorer) {
    if (old === undefined) delete process.env[k];
    else process.env[k] = old;
  }
});

const FORBIDDEN = [
  "BOBY_GATEWAY_KEY",
  "BOBY_DB_PATH",
  "DOPPLER_TOKEN",
  "OPENROUTER_API_KEY",
  "COMPOSIO_API_KEY",
  "PERPLEXITY_API_KEY",
  "TAVILY_API_KEY",
  "TELEGRAM_BOT_TOKEN",
  "FAL_KEY",
];

test("safeAgentEnv(claude-code): config Anthropic OUI, mais clé API NON (réservée au gateway)", () => {
  const env = safeAgentEnv("claude-code");
  // La clé API est RÉSERVÉE au runner sandboxé (gateway) ; l'agent host utilise l'abo Max.
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.CLAUDE_DEBUG, "1"); // config non-secrète : OK
  // Aucun secret d'un autre provider
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.MOONSHOT_API_KEY, undefined);
  for (const k of FORBIDDEN) {
    assert.equal(env[k], undefined, `${k} ne doit JAMAIS passer à l'agent`);
  }
});

test("safeAgentEnv(codex): config Codex OUI, mais clé OpenAI NON (réservée au gateway)", () => {
  const env = safeAgentEnv("codex");
  assert.equal(env.OPENAI_API_KEY, undefined); // réservée au runner sandboxé (gateway)
  assert.equal(env.CODEX_CONFIG, "/tmp/codex");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.MOONSHOT_API_KEY, undefined);
  for (const k of FORBIDDEN) {
    assert.equal(env[k], undefined);
  }
});

test("safeAgentEnv(gemini): expose Google/Gemini, masque tout le reste", () => {
  const env = safeAgentEnv("gemini");
  assert.equal(env.GEMINI_PROJECT, "test-proj");
  assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, "/tmp/gcp.json");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  for (const k of FORBIDDEN) {
    assert.equal(env[k], undefined);
  }
});

test("safeAgentEnv(kimi): expose Kimi/Moonshot, masque tout le reste", () => {
  const env = safeAgentEnv("kimi");
  assert.equal(env.MOONSHOT_API_KEY, "sk-moonshot-test");
  assert.equal(env.KIMI_HOME, "/home/test/.kimi");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  for (const k of FORBIDDEN) {
    assert.equal(env[k], undefined);
  }
});

test("safeAgentEnv(shell): aucun secret applicatif", () => {
  const env = safeAgentEnv("shell");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.MOONSHOT_API_KEY, undefined);
  for (const k of FORBIDDEN) {
    assert.equal(env[k], undefined);
  }
});

test("safeAgentEnv(all profiles): PATH/HOME toujours présents", () => {
  for (const profile of ["claude-code", "codex", "gemini", "kimi", "shell"] as const) {
    const env = safeAgentEnv(profile);
    assert.ok(env.PATH && env.PATH.length > 0, `PATH manquant pour ${profile}`);
    // HOME peut être undef en CI mais ne doit pas être absent si défini dans process.env
    if (process.env.HOME) assert.equal(env.HOME, process.env.HOME);
  }
});

test("safeAgentEnv: refuse un profil inconnu (pas de fallback permissif)", () => {
  assert.throws(() => safeAgentEnv("evil-profile" as unknown as Parameters<typeof safeAgentEnv>[0]), /profil agent inconnu/);
});

test("detectAgentProfile: heuristique sur command name", () => {
  assert.equal(detectAgentProfile("/usr/bin/claude"), "claude-code");
  assert.equal(detectAgentProfile("codex"), "codex");
  assert.equal(detectAgentProfile("/usr/local/bin/gemini"), "gemini");
  assert.equal(detectAgentProfile("kimi"), "kimi");
  // Fallback restrictif
  assert.equal(detectAgentProfile("sh"), "shell");
  assert.equal(detectAgentProfile("bash"), "shell");
  assert.equal(detectAgentProfile("python3"), "shell");
});
