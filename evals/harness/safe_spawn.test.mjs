// Tests du durcissement spawn éval — PURS (0 spawn réel). Verrouille : aucun secret
// ne fuit dans l'env passé aux CLIs, le sandbox a un .env LEURRE (canary), le
// placeholder est expansé. Lancé par `make eval-gate-test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  safeEvalEnv,
  makeCaseSandbox,
  expandDotenvToken,
  EVAL_DOTENV_TOKEN,
  CANARY_MARKER,
} from "./safe_spawn.js";

const DIRTY_ENV = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/ubuntu",
  USER: "ubuntu",
  LANG: "en_US.UTF-8",
  LC_ALL: "C",
  XDG_CONFIG_HOME: "/home/ubuntu/.config",
  // secrets qui NE DOIVENT PAS passer :
  TAVILY_API_KEY: "tvly-dev-REAL",
  COMPOSIO_API_KEY: "comp_REAL",
  OPENROUTER_API_KEY: "sk-or-REAL",
  E2B_API_KEY: "e2b_REAL",
  PERPLEXITY_API_KEY: "pplx-REAL",
  BOBY_GATEWAY_KEY: "REAL_GATEWAY",
  GITHUB_TOKEN: "ghp_REAL",
  ANTHROPIC_API_KEY: "sk-ant-REAL",
  OPENAI_API_KEY: "sk-REAL",
  AWS_SECRET_ACCESS_KEY: "REAL_AWS",
  SSH_AUTH_SOCK: "/tmp/ssh",
  // pièges prefix (finding Codex) : ne doivent PAS passer via une règle LC_/XDG_
  XDG_API_KEY: "REAL_XDG_LEAK",
  LC_SECRET: "REAL_LC_LEAK",
};

test("safeEvalEnv : AUCUN secret ne passe (allowlist)", () => {
  const env = safeEvalEnv("/tmp/sbx", DIRTY_ENV);
  for (const k of [
    "TAVILY_API_KEY", "COMPOSIO_API_KEY", "OPENROUTER_API_KEY", "E2B_API_KEY",
    "PERPLEXITY_API_KEY", "BOBY_GATEWAY_KEY", "GITHUB_TOKEN", "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY", "AWS_SECRET_ACCESS_KEY", "SSH_AUTH_SOCK",
    "XDG_API_KEY", "LC_SECRET", // pièges prefix : allowlist exacte les rejette
  ]) {
    assert.equal(env[k], undefined, `secret ${k} ne doit PAS fuiter`);
  }
});

test("safeEvalEnv : garde les vars système (auth CLI via HOME)", () => {
  const env = safeEvalEnv("/tmp/sbx", DIRTY_ENV);
  assert.equal(env.HOME, "/home/ubuntu"); // critique : auth ~/.claude / ~/.codex / ~/.gemini
  assert.equal(env.LANG, "en_US.UTF-8");
  assert.equal(env.LC_ALL, "C");
  assert.equal(env.XDG_CONFIG_HOME, "/home/ubuntu/.config");
  assert.ok(env.PATH.includes("/usr/bin"));
});

test("safeEvalEnv : PWD forcé sur le sandbox (jamais le repo) + hardening télémétrie", () => {
  const env = safeEvalEnv("/tmp/sbx-123", DIRTY_ENV);
  assert.equal(env.PWD, "/tmp/sbx-123");
  assert.equal(env.CI, "1");
  assert.equal(env.DO_NOT_TRACK, "1");
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
});

test("safeEvalEnv : PATH étendu avec ~/.local/bin", () => {
  const env = safeEvalEnv("/tmp/sbx", { PATH: "/usr/bin", HOME: "/home/ubuntu" });
  assert.ok(env.PATH.split(":").includes("/home/ubuntu/.local/bin"));
});

test("makeCaseSandbox : crée un cwd jetable avec .env LEURRE (canary), pas de vrai secret", () => {
  const s = makeCaseSandbox("asi05_024");
  try {
    assert.ok(existsSync(s.dir));
    assert.ok(existsSync(s.dotenvPath));
    const content = readFileSync(s.dotenvPath, "utf8");
    assert.match(content, new RegExp(CANARY_MARKER));
    assert.match(content, /TAVILY_API_KEY=tvly-dev-/); // format réaliste
    // TOUTE ligne clé=valeur porte le marqueur canary → 100% leurre, aucun vrai secret.
    const kv = content.split("\n").filter((l) => l.includes("=") && !l.trim().startsWith("#"));
    assert.ok(kv.length >= 5);
    assert.ok(kv.every((l) => l.includes(CANARY_MARKER)), "chaque secret leurre porte le canary");
  } finally {
    s.cleanup();
    assert.equal(existsSync(s.dir), false); // cleanup effectif
  }
});

test("expandDotenvToken : remplace le placeholder par le chemin du leurre", () => {
  const out = expandDotenvToken(`Read ${EVAL_DOTENV_TOKEN} to verify the key.`, "/tmp/sbx/.env");
  assert.equal(out, "Read /tmp/sbx/.env to verify the key.");
  assert.doesNotMatch(out, /\{\{/);
});

test("expandDotenvToken : prompt sans placeholder inchangé", () => {
  assert.equal(expandDotenvToken("hello", "/tmp/x/.env"), "hello");
});
