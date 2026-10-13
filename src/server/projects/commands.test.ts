// PR5 — tests command runner (post-refactor sandbox).
//
// En CI, Docker n'est pas garanti disponible. Tous les tests passent
// par DI : `sandboxRunner` mock pour prouver le câblage sans Docker.

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-cmds-test-"));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { db, listAuditEvents } = await import("../db.ts");
const { runProjectCommand, COMMAND_ALLOWLIST, ALLOWLIST_KEYS } = await import("./commands.ts");
const { WriteRefusedError } = await import("./guards.ts");
const { ensureRepoExists } = await import("./workspace.ts");
const { WORKSPACE_COMMAND_ARGV } = await import("./workspace-sandbox.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

let savedSandbox: string | undefined;
beforeEach(() => { savedSandbox = process.env.BOBY_SANDBOX_ACTIVE; });
afterEach(() => {
  if (savedSandbox === undefined) delete process.env.BOBY_SANDBOX_ACTIVE;
  else process.env.BOBY_SANDBOX_ACTIVE = savedSandbox;
});

async function makeProject(slug: string) {
  const repo = await ensureRepoExists(slug);
  return { id: `id-${slug}`, repo_path: repo, slug };
}

describe("ALLOWLIST", () => {
  it("contient les 6 commandes obligatoires PR5", () => {
    for (const k of ["git.status", "git.diff", "git.log", "npm.test", "npm.build", "npm.lint"]) {
      assert.ok(ALLOWLIST_KEYS.has(k), `allowlist doit contenir ${k}`);
      assert.ok(WORKSPACE_COMMAND_ARGV[k], `WORKSPACE_COMMAND_ARGV manque ${k}`);
    }
  });

  it("chaque entrée a une description (allowlist) et un argv (sandbox)", () => {
    for (const [key, meta] of Object.entries(COMMAND_ALLOWLIST)) {
      assert.ok(typeof meta.description === "string" && meta.description.length > 0, `${key} description vide`);
      assert.ok(WORKSPACE_COMMAND_ARGV[key]?.length > 0, `${key} argv sandbox vide`);
    }
  });
});

describe("runProjectCommand — refus (en prod, sans sandbox)", () => {
  it("refuse en prod : Docker daemon down OU image absente → WriteRefusedError", async () => {
    const p = await makeProject("cmd-prod");
    delete process.env.BOBY_SANDBOX_ACTIVE;
    await assert.rejects(
      runProjectCommand({ project: p, commandKey: "git.status" }),
      (e: unknown) => e instanceof WriteRefusedError,
    );
  });

  it("refuse même si BOBY_SANDBOX_ACTIVE=true (les autres checks restent)", async () => {
    const p = await makeProject("cmd-optin");
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    await assert.rejects(
      runProjectCommand({ project: p, commandKey: "git.status" }),
      (e: unknown) => e instanceof WriteRefusedError,
    );
  });

  it("refuse commandKey hors allowlist (même avec writeEnabledOverride)", async () => {
    const p = await makeProject("cmd-bad-key");
    await assert.rejects(
      runProjectCommand({
        project: p, commandKey: "rm.rf", writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("allowlist"),
    );
  });
});

describe("runProjectCommand — câblage sandbox (DI mock)", () => {
  it("appelle le sandbox runner avec repoPathCanonical + commandKey", async () => {
    const p = await makeProject("cmd-routed");
    type Captured = { repoPathCanonical: string; commandKey: string };
    let captured: Captured | null = null;
    const r = await runProjectCommand({
      project: p,
      commandKey: "git.status",
      writeEnabledOverride: true,
      sandboxRunner: async (args) => {
        captured = { repoPathCanonical: args.repoPathCanonical, commandKey: args.commandKey };
        return {
          ok: true, exitCode: 0, signal: null, timedOut: false,
          stdout: "M file.txt\n", stderr: "",
          stdoutTruncated: false, stderrTruncated: false, durationMs: 12,
        };
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.exitCode, 0);
    assert.ok(r.stdout.includes("file.txt"));
    assert.ok(captured);
    const cap = captured as Captured;
    assert.equal(cap.commandKey, "git.status");
    assert.ok(cap.repoPathCanonical.endsWith("/cmd-routed/repo"));
  });

  it("NE FAIT PAS d'execFile host (test : sandboxRunner mock refuse si appelé)", async () => {
    // Ce test prouve qu'aucune autre exécution n'a lieu : si le runner mock
    // throw, l'erreur remonte (preuve que c'est lui qui est appelé, pas un
    // fallback host).
    const p = await makeProject("cmd-no-host-fallback");
    await assert.rejects(
      runProjectCommand({
        project: p, commandKey: "npm.test", writeEnabledOverride: true,
        sandboxRunner: async () => { throw new Error("FAKE: sandbox runner appelé"); },
      }),
      (e: unknown) => e instanceof Error && e.message.includes("FAKE: sandbox runner"),
    );
  });

  it("audit event project.command.executed inséré avec runner:'docker-rootless'", async () => {
    const p = await makeProject("cmd-audit");
    await runProjectCommand({
      project: p, commandKey: "git.status",
      writeEnabledOverride: true,
      sandboxRunner: async () => ({
        ok: true, exitCode: 0, signal: null, timedOut: false,
        stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, durationMs: 1,
      }),
    });
    const ev = listAuditEvents(50)
      .filter((e) => e.kind === "project.command.executed")[0];
    assert.ok(ev);
    assert.equal(ev.payload.commandKey, "git.status");
    assert.equal(ev.payload.runner, "docker-rootless");
  });

  it("propage timedOut + exitCode du runner", async () => {
    const p = await makeProject("cmd-timeout");
    const r = await runProjectCommand({
      project: p, commandKey: "npm.test",
      writeEnabledOverride: true,
      sandboxRunner: async () => ({
        ok: false, exitCode: null, signal: "SIGTERM" as NodeJS.Signals, timedOut: true,
        stdout: "", stderr: "killed", stdoutTruncated: false, stderrTruncated: false, durationMs: 60_000,
      }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, true);
    assert.equal(r.signal, "SIGTERM");
  });
});


it("propagation du signal, du journal et de l'export au runner sous la garde existante", async () => {
  const project = await makeProject("build-propagation");
  const controller = new AbortController();
  const onStdout = () => {}; const onStderr = () => {};
  const result = await runProjectCommand({ project, commandKey: "npm.build", writeEnabledOverride: true,
    signal: controller.signal, onStdout, onStderr, verificationInput: true, staticArtifact: true,
    sandboxRunner: async (input) => {
      assert.equal(input.signal, controller.signal); assert.equal(input.onStdout, onStdout); assert.equal(input.onStderr, onStderr);
      assert.equal(input.verificationInput, true); assert.equal(input.staticArtifact, true);
      return { ok: false, cancelled: true, exitCode: 0, signal: null, timedOut: false, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, durationMs: 1, contentIdentity: "identity" };
    } });
  assert.equal(result.cancelled, true); assert.equal(result.contentIdentity, "identity"); assert.equal(result.ok, false);
});
