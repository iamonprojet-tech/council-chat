// Brief 1 v0.89.4 — test gating production de BOBY_GATEWAY_KEY.
// On vérifie LOGIQUEMENT que le branch prod refuse de booter sans clé.
// Pas d'appel process.exit dans les tests : on mock + on inspecte.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "boby-gateway-mode-"));
process.env.BOBY_DB_PATH = join(scratch, "test.sqlite");
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_LOG_DIR = join(scratch, "logs");

const restore: Array<[string, string | undefined]> = [];
function setEnv(k: string, v: string | undefined): void {
  restore.push([k, process.env[k]]);
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

let originalExit: typeof process.exit;
let exitCode: number | null = null;
let errorMessages: string[] = [];
let originalConsoleError: typeof console.error;

before(() => {
  // Intercepte process.exit pour empêcher le test de killer le runner.
  originalExit = process.exit;
  (process.exit as unknown as (code?: number) => never) = ((code?: number) => {
    exitCode = typeof code === "number" ? code : 0;
    throw new Error("__process_exit_intercepted__");
  }) as never;
  // Capture console.error pour vérifier le message FATAL.
  originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    errorMessages.push(args.map((a) => String(a)).join(" "));
  };
});

after(() => {
  process.exit = originalExit;
  console.error = originalConsoleError;
  // Reverse pour restaurer la valeur d'origine (premier capture = la vraie
  // valeur avant tout setEnv). Sinon, les setEnv successifs sur la même clé
  // laissaient l'env contaminé entre fichiers de tests.
  for (const [k, v] of [...restore].reverse()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(() => {
  exitCode = null;
  errorMessages = [];
});

test("encryptValue: prod sans BOBY_GATEWAY_KEY → FATAL + process.exit(1)", async () => {
  setEnv("NODE_ENV", "production");
  setEnv("BOBY_GATEWAY_KEY", undefined);
  // Reset le cache module-level pour forcer reload de la master key.
  const mod = await import("./credentials.ts");
  mod._resetKeyCacheForTest();
  assert.throws(() => mod.encryptValue("test"), /__process_exit_intercepted__/);
  assert.equal(exitCode, 1);
  assert.ok(
    errorMessages.some((m) => /FATAL: BOBY_GATEWAY_KEY required in production/.test(m)),
    `Attendu message FATAL, reçu: ${JSON.stringify(errorMessages)}`,
  );
});

test("encryptValue: prod avec BOBY_GATEWAY_KEY valide → fonctionne", async () => {
  setEnv("NODE_ENV", "production");
  setEnv("BOBY_GATEWAY_KEY", "a".repeat(64));
  const mod = await import("./credentials.ts");
  mod._resetKeyCacheForTest();
  const enc = mod.encryptValue("secret");
  assert.ok(enc.ciphertext_b64.length > 0);
  assert.equal(mod.decryptValue(enc), "secret");
  assert.equal(exitCode, null);
});

test("dev sans clé existante : coffre indisponible, aucune clé neuve dans SQLite", async () => {
  setEnv("NODE_ENV", "development");
  setEnv("BOBY_GATEWAY_KEY", undefined);
  setEnv("BOBY_KEYCHAIN_FILE", "/dev/null/coffre.json");
  const mod = await import("./credentials.ts");
  const { db } = await import("../../db.ts");
  mod._resetKeyCacheForTest();
  assert.throws(() => mod.encryptValue("fiche de test"), /clé maître non créée/);
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key = ?").get("gateway.master_key"), undefined);
});
