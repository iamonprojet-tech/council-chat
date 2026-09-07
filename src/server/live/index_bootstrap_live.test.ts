// Bootstrap process réel de `src/server/index.ts`.
//
// `buildApp()` est déjà couvert par les suites d'injection ; seul un vrai
// process peut exercer le bootstrap : réconciliations au boot, activation de
// la cage rootless, signaux et arrêt gracieux. Le daemon Docker dédié vient du
// même nonce éphémère que les suites `jobs/live` ; sans lui la suite se saute.
// Tout est isolé : port éphémère, base, coffre, logs, racines sandbox jetables.

import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const REPO = resolve(import.meta.dirname, "..", "..", "..");
const LIVE = process.env.BOBY_DOCKER_REQUIRE_DEDICATED === "1" &&
  (process.env.BOBY_DOCKER_SOCKET_PATH ?? "").includes("/boby-build-test/");

async function freePort(): Promise<number> {
  return await new Promise((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

async function waitForHealth(baseUrl: string, deadlineMs: number): Promise<Response> {
  const deadline = Date.now() + deadlineMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return response;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`serveur de bootstrap injoignable (${String(lastError)})`);
}

function bootstrapEnv(scratch: string, port: number, extra: Record<string, string>): Record<string, string> {
  const dirs = {
    logs: join(scratch, "logs"),
    workflows: join(scratch, "workflows"),
    media: join(scratch, "media"),
    projects: join(scratch, "projects"),
    editor: join(scratch, "editor"),
    web: join(scratch, "web-dist"),
    keys: join(scratch, "sandbox-gw-tmp"),
    results: join(scratch, "sandbox-results"),
    runtime: join(scratch, "sandbox-runtime"),
    config: join(scratch, "config"),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: scratch,
    XDG_CONFIG_HOME: dirs.config,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "/run/user/1000",
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    NO_COLOR: "1",
    COUNCIL_PORT: String(port),
    COUNCIL_COOKIE_SECURE: "false",
    BOBY_DB_PATH: join(scratch, "boot.sqlite"),
    // BOBY-AUDIT-0009 : sans racine de données, ce VRAI serveur créait
    // `<repo>/data` (council.sqlite, logs, media, sandboxes, workflows) —
    // le répertoire de données de production quand la campagne tourne depuis
    // le checkout live. Détecté par la garde d'hygiène de scripts/test-all.mjs.
    BOBY_DATA_ROOT: scratch,
    BOBY_KEYCHAIN_FILE: join(scratch, "keychain.json"),
    BOBY_LOG_DIR: dirs.logs,
    BOBY_AUDIT_JSONL_PATH: join(scratch, "audit.jsonl"),
    BOBY_WORKFLOWS_DIR: dirs.workflows,
    BOBY_MEDIA_DIR: dirs.media,
    BOBY_PROJECTS_ROOT: dirs.projects,
    BOBY_EDITOR_ROOT: dirs.editor,
    BOBY_WEB_DIST_DIR: dirs.web,
    BOBY_SANDBOX_GATEWAY_KEY_DIR: dirs.keys,
    BOBY_SANDBOX_RESULT_DIR: dirs.results,
    BOBY_SANDBOX_RUNTIME_DIR: dirs.runtime,
    BOBY_MEMORY_V2_BOOT_INDEX: "0",
    BOBY_EVAL_MODE: "0",
    BOBY_GATEWAY_MASTER_KEY: "boby-test-only-master-key-never-use-prod-0001",
    BOBY_DOCKER_REQUIRE_DEDICATED: "1",
    DOCKER_HOST: process.env.DOCKER_HOST ?? "",
    BOBY_DOCKER_SOCKET_PATH: process.env.BOBY_DOCKER_SOCKET_PATH ?? "",
    BOBY_DOCKER_EPOCH_FILE: process.env.BOBY_DOCKER_EPOCH_FILE ?? "",
    BOBY_DOCKER_DATA_ROOT: process.env.BOBY_DOCKER_DATA_ROOT ?? "",
    BOBY_EXECUTOR_DOCKER_BIN: process.env.BOBY_EXECUTOR_DOCKER_BIN ?? "docker",
    ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
    ...extra,
  };
}

async function bootAndStop(
  extra: Record<string, string>,
  stopSignal: NodeJS.Signals = "SIGTERM",
): Promise<{ code: number | null; text: string }> {
  const scratch = mkdtempSync(join(tmpdir(), "boby-index-boot-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["src/server/index.ts"], {
    cwd: REPO,
    env: bootstrapEnv(scratch, port, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output: string[] = [];
  child.stdout.on("data", (d) => output.push(String(d)));
  child.stderr.on("data", (d) => output.push(String(d)));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
    child.once("exit", (code, signal) => r({ code, signal }));
  });
  try {
    const health = await waitForHealth(`http://127.0.0.1:${port}`, 90_000);
    assert.equal(health.status, 200);
    // Le bootstrap sert bien l'API réelle, pas seulement /api/health.
    const unauth = await fetch(`http://127.0.0.1:${port}/api/settings`);
    assert.ok(unauth.status === 200 || unauth.status === 401, `statut inattendu ${unauth.status}`);
  } catch (error) {
    child.kill("SIGKILL");
    await exited;
    rmSync(scratch, { recursive: true, force: true });
    throw new Error(`${(error as Error).message}\n--- serveur ---\n${output.join("").slice(-4000)}`);
  }
  child.kill(stopSignal);
  const result = await Promise.race([
    exited,
    new Promise<never>((_r, reject) =>
      setTimeout(() => reject(new Error("arrêt gracieux dépassé")), 90_000).unref()),
  ]);
  rmSync(scratch, { recursive: true, force: true });
  return { code: result.code, text: output.join("") };
}

describe("bootstrap process serveur", { skip: !LIVE }, () => {
  it("démarre, sert l'API et s'arrête proprement sur SIGTERM", async () => {
    const { code, text } = await bootAndStop({});
    assert.equal(code, 0, text.slice(-3000));
    assert.match(text, /"msg":"shutdown"/);
  });

  // Les trois signaux d'arrêt sont câblés séparément dans le bootstrap : sans
  // les exercer, deux des trois handlers ne sont jamais entrés. Ce qui est
  // prouvé ici est le passage par l'arrêt gracieux (journal + drain), pas le
  // statut de sortie : sur SIGINT, Node fait suivre son propre statut 128+2
  // après le handler, alors que SIGHUP et SIGTERM rendent le code choisi.
  for (const [signal, allowedCodes] of [["SIGINT", [0, 130]], ["SIGHUP", [0]]] as const) {
    it(`s'arrête proprement sur ${signal}`, async () => {
      const { code, text } = await bootAndStop({}, signal);
      assert.ok(allowedCodes.includes(code as never), `${signal}: code ${code}\n${text.slice(-3000)}`);
      assert.match(text, new RegExp(`"msg":"shutdown","signal":"${signal}"`));
      assert.doesNotMatch(text, /shutdown incomplet|shutdown sandbox non prouvé/);
    });
  }

  it("active la cage rootless quand BOBY_ENABLE_SANDBOX=1 et refuse l'agent hôte", async () => {
    const { code, text } = await bootAndStop({
      BOBY_ENABLE_SANDBOX: "1",
      BOBY_AGENT: "claude",
      BOBY_SANDBOX_PROFILE: "saas-test",
    });
    assert.equal(code, 0, text.slice(-3000));
    assert.match(text, /cage Docker rootless activée|BOBY_AGENT forcé à 'stub'/);
    assert.match(text, /"msg":"shutdown"/);
  });
});
