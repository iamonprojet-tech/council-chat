// Test de la garde de version agy du connecteur Gemini (Antigravity CLI).
// La sécu du membre council (read-only via `--sandbox -p`) dépend d'agy >= 1.0.6.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  AGY_MODELS_TIMEOUT_MS,
  DEFAULT_AGY_MODEL,
  agyMeetsMinVersion,
  buildGeminiCliArgs,
  classifyAgyModelList,
  classifyGeminiProviderError,
  geminiChildEnv,
  parseAgyModelIds,
} from "./gemini-cli.ts";

test("Gemini proxy optionnel : absence, schémas valides et invalide", () => {
  const previous = process.env.GEMINI_PROXY_URL;
  try {
    delete process.env.GEMINI_PROXY_URL;
    assert.equal(geminiChildEnv({ PATH: "/bin" }).HTTPS_PROXY, undefined);
    process.env.GEMINI_PROXY_URL = "socks5h://proxy.example:1080";
    const env = geminiChildEnv({ PATH: "/bin" });
    assert.equal(env.HTTPS_PROXY, process.env.GEMINI_PROXY_URL);
    assert.equal(env.ALL_PROXY, process.env.GEMINI_PROXY_URL);
    for (const scheme of ["http", "https", "socks5"]) {
      process.env.GEMINI_PROXY_URL = `${scheme}://proxy.example:8080`;
      assert.equal(geminiChildEnv({}).ALL_PROXY, process.env.GEMINI_PROXY_URL);
    }
    process.env.GEMINI_PROXY_URL = "ftp://proxy.example:21";
    assert.throws(() => geminiChildEnv({}), /schéma autorisé/);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_PROXY_URL;
    else process.env.GEMINI_PROXY_URL = previous;
  }
});

test("Gemini masque l'erreur de région fournisseur", () => {
  assert.equal(classifyGeminiProviderError(new Error("User location is not supported: secret")), "région réseau non prise en charge");
  assert.equal(classifyGeminiProviderError(new Error("other secret")), "erreur fournisseur Gemini");
});

test("le catalogue Gemini tolère la latence du proxy tout en restant borné", () => {
  assert.equal(AGY_MODELS_TIMEOUT_MS, 20_000);
  assert.ok(AGY_MODELS_TIMEOUT_MS < 30_000);
});

test("healthCheck refuse le proxy invalide avant tout lancement agy", async () => {
  const previousProxy = process.env.GEMINI_PROXY_URL;
  const previousCli = process.env.GEMINI_CLI;
  process.env.GEMINI_PROXY_URL = "ftp://proxy.example:21";
  process.env.GEMINI_CLI = "/chemin/inexistant/agy";
  try {
    const { GeminiCliConnector } = await import("./gemini-cli.ts");
    const health = await new GeminiCliConnector().healthCheck();
    assert.equal(health.inference_tested, false);
    assert.match(health.detail, /GEMINI_PROXY_URL invalide/);
  } finally {
    if (previousProxy === undefined) delete process.env.GEMINI_PROXY_URL; else process.env.GEMINI_PROXY_URL = previousProxy;
    if (previousCli === undefined) delete process.env.GEMINI_CLI; else process.env.GEMINI_CLI = previousCli;
  }
});

test("agyMeetsMinVersion : refuse < 1.0.6 (fail-closed), accepte >=", () => {
  // < 1.0.6 → refus (la garantie read-only de --sandbox -p n'existe pas encore).
  assert.equal(agyMeetsMinVersion("1.0.5"), false);
  assert.equal(agyMeetsMinVersion("1.0.0"), false);
  assert.equal(agyMeetsMinVersion("0.46.0"), false); // ancien versioning gemini-cli
  // >= 1.0.6 → OK.
  assert.equal(agyMeetsMinVersion("1.0.6"), true);
  assert.equal(agyMeetsMinVersion("1.0.11"), true);
  assert.equal(agyMeetsMinVersion("1.2.0"), true);
  assert.equal(agyMeetsMinVersion("2.0.0"), true);
  // Tolère du texte autour de la version.
  assert.equal(agyMeetsMinVersion("agy version 1.0.11\n"), true);
  // Version illisible → refus (fail-closed).
  assert.equal(agyMeetsMinVersion("unknown"), false);
  assert.equal(agyMeetsMinVersion(""), false);
});

test("le modèle Gemini par défaut utilise un ID réellement accepté par agy", () => {
  assert.equal(DEFAULT_AGY_MODEL, "gemini-4-hydrogen-low");
  const args = buildGeminiCliArgs("test");
  assert.deepEqual(args.slice(0, 2), ["--model", "gemini-4-hydrogen-low"]);
  assert.equal(args.includes("Gemini 3.5 Flash (High)"), false);
});

test("parseAgyModelIds ne confond jamais libellé humain et ID machine", () => {
  const ids = parseAgyModelIds([
    "Fetching available models...",
    "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
    "gemini-3.7-flash-low\tGemini 3.7 Flash (Low)",
  ].join("\n"));
  assert.deepEqual(ids, new Set(["gemini-3.8-flash-high", "gemini-3.7-flash-low"]));
  assert.equal(ids.has("Gemini 3.8 Flash (High)"), false);
});

test("classifyAgyModelList sépare liste inaccessible et modèle réellement absent", () => {
  const listed = "gemini-4-hydrogen-low\tGemini 3.8 Flash (Low)\n";
  assert.equal(classifyAgyModelList({ code: 1, stdout: listed }, DEFAULT_AGY_MODEL), "unavailable");
  assert.equal(classifyAgyModelList({ code: 0, stdout: "sortie inattendue" }, DEFAULT_AGY_MODEL), "unavailable");
  assert.equal(classifyAgyModelList({ code: 0, stdout: listed }, "gemini-obsolete"), "invalid_model");
  assert.equal(classifyAgyModelList({ code: 0, stdout: listed }, DEFAULT_AGY_MODEL), "valid");
});

test("Gemini transporte le signal et streame via un faux agy local", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-gemini-stream-"));
  const fake = join(root, "agy-fixture");
  // Interpréteur = le node courant (pas `/usr/bin/node`, absent hors Linux).
  writeFileSync(fake, `#!${process.execPath}
if (process.argv.includes("--version")) process.stdout.write("agy 1.1.24\\n");
else if (process.argv.includes("models")) process.stdout.write("gemini-4-hydrogen-low\\tGemini 3.8 Flash (Low)\\n");
else process.stdout.write("réponse locale");
`, { mode: 0o700 });
  chmodSync(fake, 0o700);
  const worker = [
    "const { GeminiCliConnector } = await import('./src/server/connectors/gemini-cli.ts');",
    "const connector = new GeminiCliConnector(); const controller = new AbortController();",
    "const handle = await connector.sendMessage({ prompt: 'test', history: [], signal: controller.signal });",
    "const chunks = []; for await (const chunk of connector.fetchReply(handle)) chunks.push(chunk);",
    "console.log('BOBY_GEMINI_STREAM ' + JSON.stringify({ chunks, sameSignal: handle.internal.signal === controller.signal, health: await connector.healthCheck() }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    GEMINI_CLI: fake,
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8", env, timeout: 10_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_GEMINI_STREAM "));
    assert.ok(line, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
    const proof = JSON.parse(line.slice("BOBY_GEMINI_STREAM ".length));
    assert.deepEqual(proof.chunks, [{ delta: "réponse locale" }]);
    assert.equal(proof.sameSignal, true);
    assert.deepEqual(proof.health, {
      ok: true,
      available: true,
      authenticated: null,
      inference_tested: false,
      failed: false,
      detail: "CLI `" + fake + "` disponible, modèle gemini-4-hydrogen-low reconnu.",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Gemini distingue liste inaccessible et modèle absent sans fournisseur", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-gemini-health-"));
  mkdirSync(root, { recursive: true });
  const makeFake = (name: string, modelsBody: string, modelsExit = 0): string => {
    const file = join(root, name);
    writeFileSync(file, `#!${process.execPath}
if (process.argv.includes("--version")) { process.stdout.write("agy 1.1.24\\n"); process.exit(0); }
if (process.argv.includes("models")) { process.stdout.write(${JSON.stringify(modelsBody)}); process.exit(${modelsExit}); }
`, { mode: 0o700 });
    chmodSync(file, 0o700);
    return file;
  };
  const cases = [
    { name: "models-error", cli: makeFake("agy-error", "", 1), expected: "inaccessible" },
    { name: "models-empty", cli: makeFake("agy-empty", "sortie inattendue\n"), expected: "inaccessible" },
    { name: "model-absent", cli: makeFake("agy-absent", "gemini-other\tOther\n"), expected: "absent" },
  ];
  try {
    for (const fixture of cases) {
      const worker = [
        "const { GeminiCliConnector } = await import('./src/server/connectors/gemini-cli.ts');",
        "console.log('BOBY_GEMINI_HEALTH ' + JSON.stringify(await new GeminiCliConnector().healthCheck()));",
      ].join("\n");
      const env: Record<string, string> = {
        PATH: "/usr/bin:/bin",
        HOME: root,
        // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
        // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
        BOBY_DATA_ROOT: root,
        NODE_ENV: "test",
        NODE_NO_WARNINGS: "1",
        GEMINI_CLI: fixture.cli,
      };
      if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
      const result = spawnSync(process.execPath, [
        "--experimental-strip-types", "--input-type=module", "-e", worker,
      ], { cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8", env, timeout: 10_000 });
      assert.equal(result.status, 0, `${fixture.name}: ${result.stderr || result.stdout}`);
      const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_GEMINI_HEALTH "));
      assert.ok(line, fixture.name);
      const health = JSON.parse(line.slice("BOBY_GEMINI_HEALTH ".length));
      assert.equal(health.ok, false, fixture.name);
      assert.equal(health.available, true, fixture.name);
      assert.equal(health.inference_tested, false, fixture.name);
      assert.equal(health.failed, true, fixture.name);
      if (fixture.expected === "absent") assert.match(health.detail, /configuré absent/u);
      else assert.equal(health.detail, "CLI disponible, liste des modèles inaccessible.");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Gemini ferme proprement si agy disparaît entre version et models", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-gemini-disappears-"));
  const fake = join(root, "agy-disappears");
  writeFileSync(fake, `#!${process.execPath}
const { unlinkSync } = require("node:fs");
if (process.argv.includes("--version")) {
  unlinkSync(process.argv[1]);
  process.stdout.write("agy 1.1.24\\n");
  process.exit(0);
}
`, { mode: 0o700 });
  chmodSync(fake, 0o700);
  const worker = [
    "const { GeminiCliConnector } = await import('./src/server/connectors/gemini-cli.ts');",
    "console.log('BOBY_GEMINI_DISAPPEARS ' + JSON.stringify(await new GeminiCliConnector().healthCheck()));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    GEMINI_CLI: fake,
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8", env, timeout: 10_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_GEMINI_DISAPPEARS "));
    assert.ok(line, result.stdout);
    assert.deepEqual(JSON.parse(line.slice("BOBY_GEMINI_DISAPPEARS ".length)), {
      ok: false,
      available: true,
      authenticated: null,
      inference_tested: false,
      failed: true,
      detail: "CLI disponible, liste des modèles inaccessible.",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Gemini : l'arrêt de la connexion par compte Google est dit en clair, pas « erreur fournisseur »", async () => {
  const { classifyGeminiProviderError, GOOGLE_ACCOUNT_ENDED } = await import("./gemini-cli.ts");
  const { explainConnectorError } = await import("./user_messages.ts");
  const raw = new Error("gemini a échoué (code 1) : IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals.");
  const msg = classifyGeminiProviderError(raw);
  assert.equal(msg, GOOGLE_ACCOUNT_ENDED);
  assert.match(explainConnectorError({ id: "gemini", displayName: "Gemini", kind: "cli" }, new Error(msg)), /clé API/);
});

test("Gemini (Antigravity) : agy non connecté est dit en clair, avec la commande exacte de connexion", async () => {
  const { classifyGeminiProviderError, AGY_SIGNED_OUT_RE, GeminiCliConnector } = await import("./gemini-cli.ts");
  const { explainConnectorError } = await import("./user_messages.ts");
  assert.equal(new GeminiCliConnector().displayName, "Gemini (Antigravity)");
  // Sorties réelles d'agy 1.4.0 non connecté (16 octobre 2026) : mode -p, puis `agy models`.
  for (const raw of ["error: authentication failed or timed out", "Authentication required. Please visit the URL to log in", "Error: Please sign in to view available models.", "Print mode: not logged in and no controlling terminal"]) {
    assert.match(raw, AGY_SIGNED_OUT_RE);
    const msg = explainConnectorError({ id: "gemini", displayName: "Gemini (Antigravity)", kind: "cli" }, new Error(classifyGeminiProviderError(new Error(raw))));
    assert.match(msg, /n'est pas connecté à votre compte/);
    assert.match(msg, /lancez `agy` \(sans rien ajouter\)/);
  }
});

test("Gemini (Antigravity) : un agy déconnecté (fixture) donne « non connectée » sans appel payant", async () => {
  const root = mkdtempSync(join(tmpdir(), "boby-agy-out-"));
  const bin = join(root, "agy");
  writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.4.0; exit 0; fi\necho "Fetching available models..."; echo "Error: Please sign in to view available models. Launch the CLI without arguments to sign in." >&2; exit 1\n');
  chmodSync(bin, 0o700);
  const previous = process.env.GEMINI_CLI;
  process.env.GEMINI_CLI = bin;
  try {
    const { GeminiCliConnector } = await import(`./gemini-cli.ts?${Math.random()}`);
    const h = await new GeminiCliConnector().healthCheck();
    assert.equal(h.authenticated, false);
    assert.equal(h.needsLogin, true);
    assert.match(h.reason as string, /lancez `agy`/);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_CLI; else process.env.GEMINI_CLI = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
