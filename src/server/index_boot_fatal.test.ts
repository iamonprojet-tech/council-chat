// Filet de dernier recours du bootstrap : un crash fatal qui survient AVANT
// l'installation du coordinateur d'arrêt (`coordinatedShutdown`, index.ts:191).
//
// C'est la seule fenêtre où `handleFatal` ne peut déléguer à `gracefulShutdown` :
// il doit alors tracer le crash et armer sa propre sortie. Aucun test ne
// couvrait cette fenêtre, parce qu'elle se referme dès la ligne 191 : il faut
// donc faire échouer le boot AVANT, ici sur la première lecture de `settings`.
//
// Aucun daemon Docker n'est nécessaire : le process meurt bien avant
// l'initialisation du runtime sandbox.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const ENTRY = resolve(process.cwd(), "src/server/index.ts");

/**
 * Ligne de la PREMIÈRE lecture de `settings` du boot, dérivée du source.
 *
 * Elle était épinglée en dur, donc tout import ajouté en tête d'`index.ts`
 * cassait ce test pour une raison sans rapport avec ce qu'il vérifie. Ce qui
 * compte est que la trace pointe cette lecture-là, pas un numéro figé.
 */
function bootSettingsReadLine(): number {
  const lines = readFileSync(ENTRY, "utf8").split("\n");
  const index = lines.findIndex(function isBootSettingRead(line) {
    return line.includes('getSetting("audit.chain.hmac_active")');
  });
  assert.ok(index >= 0, "lecture de settings du boot introuvable dans index.ts");
  return index + 1;
}
const DB_URL = pathToFileURL(resolve(process.cwd(), "src/server/db.ts")).href;

interface FatalBoot {
  code: number | null;
  stdout: string;
  stderr: string;
}

function bootUntilExit(env: Record<string, string>): Promise<FatalBoot> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd: process.cwd(), env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`le bootstrap n'est pas mort seul\n${stdout}\n${stderr}`));
    }, 60_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); rejectPromise(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

test("crash fatal avant le coordinateur d'arrêt : tracé, sans arrêt coordonné", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-index-fatal-"));
  try {
    for (const name of ["home", "logs", "workflows", "media"]) {
      mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
    }
    const env: Record<string, string> = {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: join(dir, "home"),
      NODE_ENV: "test",
      NO_COLOR: "1",
      NODE_NO_WARNINGS: "1",
      COUNCIL_PORT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      XDG_CONFIG_HOME: join(dir, "home", ".config"),
      BOBY_KEYCHAIN_FILE: join(dir, "keychain.json"),
      BOBY_GATEWAY_MASTER_KEY: "boby-test-only-master-key-never-use-prod-0001",
      BOBY_DB_PATH: join(dir, "council.sqlite"),
      BOBY_DATA_ROOT: dir,
      BOBY_LOG_DIR: join(dir, "logs"),
      BOBY_AUDIT_JSONL_PATH: join(dir, "audit.jsonl"),
      BOBY_WORKFLOWS_DIR: join(dir, "workflows"),
      BOBY_MEDIA_DIR: join(dir, "media"),
      BOBY_MEMORY_V2_BOOT_INDEX: "0",
    };

    // 1. Schéma complet, tel que le produit le crée.
    const created = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(DB_URL)});`,
    ], { cwd: process.cwd(), env, encoding: "utf8" });
    assert.equal(created.status, 0, created.stderr);

    // 2. `settings` porte le schéma d'une autre version (restauration d'une
    //    sauvegarde, migration partielle) : `CREATE TABLE IF NOT EXISTS` est un
    //    no-op au chargement, mais la première LECTURE échouera.
    const mangled = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `
        const { DatabaseSync } = await import("node:sqlite");
        new DatabaseSync(process.env.BOBY_DB_PATH)
          .exec("ALTER TABLE settings RENAME COLUMN value TO valeur");
      `,
    ], { cwd: process.cwd(), env, encoding: "utf8" });
    assert.equal(mangled.status, 0, mangled.stderr);

    const outcome = await bootUntilExit(env);

    // Le crash est intercepté et tracé de façon structurée : il ne disparaît
    // pas dans une stack Node brute.
    assert.match(outcome.stderr, /"msg":"process\.uncaughtException"/);
    assert.match(outcome.stderr, /no such column: value/);
    // Il survient bien AVANT l'installation du coordinateur d'arrêt : la trace
    // pointe la lecture de settings du boot, pas une étape postérieure.
    assert.match(outcome.stderr, new RegExp(`index\\.ts:${bootSettingsReadLine()}`));
    // Donc aucun arrêt coordonné n'est tenté : pas de drain, pas de
    // "shutdown", pas de sonde sandbox — il n'existe encore aucun runner.
    assert.equal(outcome.stdout.includes('"msg":"shutdown"'), false);
    assert.equal(outcome.stderr.includes('"msg":"shutdown"'), false);
    assert.equal(outcome.stderr.includes("shutdown incomplet"), false);
    // Le serveur n'a jamais été exposé : le crash précède tout ingress.
    assert.equal(outcome.stdout.includes("backend prêt"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
