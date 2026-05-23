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
const { assertWriteAllowed, WriteRefusedError, isSandboxActive } = await import("./guards.ts");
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
        sandboxActiveOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("repo_path"),
    );
  });
});

describe("assertWriteAllowed — sandbox", () => {
  it("refuse si sandbox inactive (env not true)", async () => {
    const p = await makeProject("sandbox-off");
    delete process.env.BOBY_SANDBOX_ACTIVE;
    assert.throws(
      () => assertWriteAllowed({ project: p }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("sandbox"),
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

  it("accepte si override true (skip Docker check)", async () => {
    const p = await makeProject("sandbox-override");
    const r = assertWriteAllowed({ project: p, sandboxActiveOverride: true });
    assert.ok(r.repoPathCanonical.endsWith("/sandbox-override/repo"));
  });
});

describe("assertWriteAllowed — path traversal / symlink", () => {
  it("refuse si repo_path hors PROJECTS_ROOT (traversal)", () => {
    // Pointage direct vers /tmp (hors PROJECTS_ROOT)
    assert.throws(
      () => assertWriteAllowed({
        project: { id: "x", repo_path: "/tmp", slug: "bad" },
        sandboxActiveOverride: true,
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
        sandboxActiveOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("traversal"),
    );
    rmSync(sym, { force: true });
  });

  it("refuse si repo_path inexistant", () => {
    assert.throws(
      () => assertWriteAllowed({
        project: { id: "x", repo_path: join(process.env.BOBY_PROJECTS_ROOT!, "does-not-exist"), slug: "ghost" },
        sandboxActiveOverride: true,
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
        sandboxActiveOverride: true,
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
        sandboxActiveOverride: true,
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
      sandboxActiveOverride: true,
    });
    assert.ok(r.repoPathCanonical);
  });
});

describe("isSandboxActive", () => {
  it("false si env != true", () => {
    delete process.env.BOBY_SANDBOX_ACTIVE;
    assert.equal(isSandboxActive(), false);
    process.env.BOBY_SANDBOX_ACTIVE = "false";
    assert.equal(isSandboxActive(), false);
    process.env.BOBY_SANDBOX_ACTIVE = "yes";
    assert.equal(isSandboxActive(), false);
  });

  // Note : on ne teste pas le cas "Docker dispo" parce que ça dépend de
  // l'env de test — couvert par les tests inject quand le service tourne.
});
