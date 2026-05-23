// PR3 — tests guards : assertWriteAllowed couvre tous les vecteurs Bibi.

import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-guards-test-"));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { db } = await import("../db.ts");
const {
  assertWriteAllowed,
  WriteRefusedError,
  isWriteEnabled,
  getSandboxStatus,
  REAL_WORKSPACE_SANDBOX_WIRED,
} = await import("./guards.ts");
const { ensureRepoExists } = await import("./workspace.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

let savedSandbox: string | undefined;
beforeEach(() => {
  savedSandbox = process.env.BOBY_SANDBOX_ACTIVE;
});
afterEach(() => {
  if (savedSandbox === undefined) delete process.env.BOBY_SANDBOX_ACTIVE;
  else process.env.BOBY_SANDBOX_ACTIVE = savedSandbox;
});

// Helper : projet minimal
async function makeProject(slug: string): Promise<{ id: string; repo_path: string; slug: string }> {
  const repo = await ensureRepoExists(slug);
  return { id: `id-${slug}`, repo_path: repo, slug };
}

describe("assertWriteAllowed — projet manquant", () => {
  it("throw si project null/undefined", () => {
    // @ts-expect-error : test runtime
    assert.throws(() => assertWriteAllowed({ project: null }), (e: unknown) => e instanceof WriteRefusedError);
  });

  it("throw si repo_path null", () => {
    assert.throws(
      () => assertWriteAllowed({
        project: { id: "x", repo_path: null, slug: null },
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("repo_path"),
    );
  });
});

describe("assertWriteAllowed — write gating", () => {
  it("refuse si rien n'est setup (env vide) — priorité au message 'not wired yet'", async () => {
    const p = await makeProject("sandbox-off");
    delete process.env.BOBY_SANDBOX_ACTIVE;
    // PR3 : wired=false est prioritaire dans la chaîne de messages, car
    // c'est le SEUL check vraiment hardcodé et non-flippable par env.
    assert.throws(
      () => assertWriteAllowed({ project: p }),
      (e: unknown) =>
        e instanceof WriteRefusedError &&
        e.reason === "workspace write executor not wired yet",
    );
  });

  it("refuse si env BOBY_SANDBOX_ACTIVE=false explicite", async () => {
    const p = await makeProject("sandbox-explicitly-off");
    process.env.BOBY_SANDBOX_ACTIVE = "false";
    assert.throws(
      () => assertWriteAllowed({ project: p }),
      (e: unknown) => e instanceof WriteRefusedError,
    );
  });

  it("accepte si writeEnabledOverride=true (simule futur câblage PR4+)", async () => {
    // CETTE OPTION N'EXISTE QUE POUR LES TESTS — elle simule le state
    // post-PR4 où Docker rootless est câblé. Aucun code prod ne doit la
    // passer.
    const p = await makeProject("sandbox-override");
    const r = assertWriteAllowed({ project: p, writeEnabledOverride: true });
    assert.ok(r.repoPathCanonical.endsWith("/sandbox-override/repo"));
  });
});

describe("assertWriteAllowed — REAL_WORKSPACE_SANDBOX_WIRED gate (audit Bibi post-PR3)", () => {
  it("REAL_WORKSPACE_SANDBOX_WIRED est false en PR3 (hardcodé)", () => {
    assert.equal(REAL_WORKSPACE_SANDBOX_WIRED, false, "PR3 ne câble pas l'executor — doit rester false");
  });

  it("refuse avec message 'workspace write executor not wired yet' même si BOBY_SANDBOX_ACTIVE=true", async () => {
    // Cas critique audit Bibi : si Docker devient dispo + opt-in fait,
    // le write doit RESTER bloqué tant que wired=false. Le message
    // d'erreur doit être explicite pour ne pas tromper Bibi.
    const p = await makeProject("wired-gate");
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    assert.throws(
      () => assertWriteAllowed({ project: p }),
      (e: unknown) =>
        e instanceof WriteRefusedError &&
        e.reason === "workspace write executor not wired yet",
    );
  });
});

describe("assertWriteAllowed — path traversal / symlink", () => {
  it("refuse si repo_path hors PROJECTS_ROOT (traversal)", () => {
    // Pointage direct vers /tmp (hors PROJECTS_ROOT)
    assert.throws(
      () => assertWriteAllowed({
        project: { id: "x", repo_path: "/tmp", slug: "bad" },
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("traversal"),
    );
  });

  it("refuse symlink qui pointe hors PROJECTS_ROOT", async () => {
    const sym = join(process.env.BOBY_PROJECTS_ROOT!, "evil-symlink");
    try { rmSync(sym, { force: true }); } catch { /* */ }
    symlinkSync("/tmp", sym);
    assert.throws(
      () => assertWriteAllowed({
        project: { id: "x", repo_path: sym, slug: "evil" },
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("traversal"),
    );
    rmSync(sym, { force: true });
  });

  it("refuse si repo_path inexistant", () => {
    assert.throws(
      () => assertWriteAllowed({
        project: { id: "x", repo_path: join(process.env.BOBY_PROJECTS_ROOT!, "does-not-exist"), slug: "ghost" },
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("realpath"),
    );
  });
});

describe("assertWriteAllowed — allowlist commandes", () => {
  it("refuse si commandKey hors allowlist", async () => {
    const p = await makeProject("allowlist-test");
    assert.throws(
      () => assertWriteAllowed({
        project: p,
        commandKey: "rm.rf",
        allowlist: new Set(["git.status", "npm.test"]),
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("allowlist"),
    );
  });

  it("refuse si allowlist vide", async () => {
    const p = await makeProject("allowlist-empty");
    assert.throws(
      () => assertWriteAllowed({
        project: p,
        commandKey: "anything",
        allowlist: new Set(),
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError,
    );
  });

  it("accepte si commandKey présente", async () => {
    const p = await makeProject("allowlist-ok");
    const r = assertWriteAllowed({
      project: p,
      commandKey: "git.status",
      allowlist: new Set(["git.status"]),
      writeEnabledOverride: true,
    });
    assert.ok(r.repoPathCanonical);
  });
});

describe("isWriteEnabled / getSandboxStatus", () => {
  it("isWriteEnabled = false par défaut en prod (wired=false)", () => {
    delete process.env.BOBY_SANDBOX_ACTIVE;
    assert.equal(isWriteEnabled(), false);
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    // Même avec opt-in true, wired=false → writeEnabled doit rester false.
    assert.equal(isWriteEnabled(), false, "wired gate doit dominer");
  });

  it("getSandboxStatus expose realWorkspaceSandboxWired:false + writeEnabled:false", () => {
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    const s = getSandboxStatus();
    assert.equal(s.optIn, true);
    assert.equal(s.realWorkspaceSandboxWired, false, "PR3 — wired hardcodé false");
    assert.equal(s.writeEnabled, false, "wired=false force writeEnabled=false");
  });

  it("aucun test ne doit laisser croire que opt-in seul = prod prête", () => {
    // Vérification documentaire : opt-in vrai sans wired ne suffit pas.
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    assert.equal(isWriteEnabled(), false);
  });
});
