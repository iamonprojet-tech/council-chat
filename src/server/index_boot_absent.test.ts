// Poste sans cage (app Mac) prouvé sur le VRAI bootstrap (`node src/server/index.ts`) :
// sans aucun daemon Docker, `BOBY_SANDBOX_ABSENT=1` fait démarrer le serveur au lieu de
// l'arrêter ; sans ce drapeau, ou avec le daemon dédié exigé (VPS), rien ne change.

import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ENTRY = resolve(import.meta.dirname, "index.ts");
const scratch: string[] = [];
process.on("exit", () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function bootEnv(extra: Record<string, string>): { dir: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), "boby-boot-absent-"));
  scratch.push(dir);
  for (const name of ["home", "logs", "workflows", "media", "bin"]) {
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
  }
  return {
    dir,
    env: {
      // Aucun client Docker joignable : le PATH ne contient qu'un dossier vide et le système.
      PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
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
      BOBY_EXECUTOR_DOCKER_BIN: join(dir, "bin", "docker"),
      ...extra,
    },
  };
}

interface Outcome { code: number | null; stdout: string; stderr: string }

/** Démarre ; envoie SIGTERM dès « backend prêt » ; résout à la sortie. */
function boot(env: Record<string, string>): Promise<Outcome> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd: process.cwd(), env });
    let stdout = "";
    let stderr = "";
    let signalled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`bootstrap bloqué\n${stdout}\n${stderr}`));
    }, 60_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => {
      stdout += c;
      if (!signalled && stdout.includes('"msg":"backend prêt"')) {
        signalled = true;
        child.kill("SIGTERM");
      }
    });
    child.stderr.on("data", (c: string) => { stderr += c; });
    child.on("error", (e) => { clearTimeout(timer); rejectPromise(e); });
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
  });
}

test("poste sans cage : démarre sans Docker, agent hôte inerte, arrêt propre", async () => {
  const { dir, env } = bootEnv({ BOBY_SANDBOX_ABSENT: "1", BOBY_AGENT: "claude" });
  const out = await boot(env);
  const trace = out.stdout + out.stderr;
  assert.equal(out.code, 0, trace);
  assert.match(out.stdout, /"msg":"cage absente sur ce poste : actions confinées refusées"/);
  assert.match(out.stdout, /"msg":"backend prêt"/);
  // L'agent dangereux demandé ne tourne jamais hors cage.
  assert.match(out.stdout, /BOBY_AGENT forcé à 'stub'/);
  assert.match(out.stdout, /"agent_mode":"stub","sandbox_active":false/);
  assert.equal(trace.includes("shutdown sandbox non prouvé"), false);
  const audit = readFileSync(join(dir, "audit.jsonl"), "utf8");
  assert.match(audit, /security\.sandbox_runtime_degraded/);
  assert.match(audit, /security\.unsandboxed_agent_blocked/);
});

test("sans le drapeau : refus de démarrer, comme avant", async () => {
  const { env } = bootEnv({});
  const out = await boot(env);
  const trace = out.stdout + out.stderr;
  assert.notEqual(out.code, 0, trace);
  assert.match(trace, /daemon Docker dédié non exigé/);
  assert.equal(trace.includes("backend prêt"), false);
});

test("drapeau + daemon dédié exigé (VPS) : le drapeau est ignoré, l'arrêt reste fatal", async () => {
  const { env } = bootEnv({ BOBY_SANDBOX_ABSENT: "1", BOBY_DOCKER_REQUIRE_DEDICATED: "1" });
  const out = await boot(env);
  const trace = out.stdout + out.stderr;
  assert.notEqual(out.code, 0, trace);
  assert.match(trace, /frontière daemon dédié incomplète/);
  assert.equal(trace.includes("cage absente"), false);
  assert.equal(trace.includes("backend prêt"), false);
});
