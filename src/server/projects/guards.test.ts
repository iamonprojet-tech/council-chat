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

describe("assertWriteAllowed — write gating (PR5)", () => {
  it("refuse en prod : env vide → WriteRefusedError (Docker/rootless/image manquants)", async () => {
    const p = await makeProject("sandbox-off");
    delete process.env.BOBY_SANDBOX_ACTIVE;
    assert.throws(
      () => assertWriteAllowed({ project: p }),
      (e: unknown) => e instanceof WriteRefusedError,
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

  it("accepte si writeEnabledOverride=true (simule sandbox real ready)", async () => {
    // CETTE OPTION N'EXISTE QUE POUR LES TESTS — elle simule le state
    // post-build (Docker rootless + image présente + opt-in). Aucun code
    // prod ne doit la passer.
    const p = await makeProject("sandbox-override");
    const r = assertWriteAllowed({ project: p, writeEnabledOverride: true });
    assert.ok(r.repoPathCanonical.endsWith("/sandbox-override/repo"));
  });
});

describe("override write interdit hors tests", () => {
  it("refuse les deux valeurs explicites en production", async () => {
    const project = await makeProject("production-no-override");
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      for (const writeEnabledOverride of [true, false]) {
        assert.throws(() => assertWriteAllowed({ project, writeEnabledOverride }),
          (error) => error instanceof WriteRefusedError && error.reason === "override write réservé aux tests");
      }
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
    }
  });
});

describe("frontière lifecycle du workspace sandbox", () => {
  it("le raccordement code ne remplace pas le boot lifecycle", () => {
    assert.equal(REAL_WORKSPACE_SANDBOX_WIRED, true);
    assert.equal(getSandboxStatus().lifecycleReady, false, "mutateurs Docker hors lifecycle interdits");
  });

  it("Docker rootful/sudo ne suffit pas — writeEnabled reste false", () => {
    // En CI / VPS sans Docker rootless, getSandboxStatus retourne au
    // moins un sous-check false. La preuve : opt-in true seul ne suffit pas.
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    const s = getSandboxStatus();
    assert.ok(
      !s.dockerAvailable || !s.dockerRootless || !s.workspaceImageAvailable || !s.realWorkspaceSandboxWired || !s.lifecycleReady,
      `attendu au moins un sous-check false : ${JSON.stringify(s)}`,
    );
    assert.equal(s.writeEnabled, false);
  });

  it("opt-in=false → writeEnabled=false (peu importe Docker)", () => {
    delete process.env.BOBY_SANDBOX_ACTIVE;
    const s = getSandboxStatus();
    assert.equal(s.optIn, false);
    assert.equal(s.writeEnabled, false);
  });

  it("refuse même si BOBY_SANDBOX_ACTIVE=true (sous-checks runtime tiennent)", async () => {
    const p = await makeProject("wired-no-docker");
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    assert.throws(
      () => assertWriteAllowed({ project: p }),
      (e: unknown) => e instanceof WriteRefusedError,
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

describe("isWriteEnabled / getSandboxStatus (PR5 shape)", () => {
  it("isWriteEnabled = false par défaut en prod (sous-checks runtime)", () => {
    delete process.env.BOBY_SANDBOX_ACTIVE;
    assert.equal(isWriteEnabled(), false);
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    // Le verrou lifecycle reste autoritaire, même si Docker est présent.
    assert.equal(isWriteEnabled(), false, "sous-checks runtime doivent dominer");
  });

  it("shape PR5 : 7 champs booléens + dockerEndpoint/dockerReason optionnels", () => {
    const s = getSandboxStatus();
    for (const k of ["optIn", "dockerAvailable", "dockerRootless", "workspaceImageAvailable", "realWorkspaceSandboxWired", "lifecycleReady", "writeEnabled"] as const) {
      assert.equal(typeof s[k], "boolean", `${k} doit être boolean`);
    }
    assert.equal(s.realWorkspaceSandboxWired, true);
    assert.equal(s.lifecycleReady, false);
  });

  it("opt-in seul ne suffit JAMAIS (audit Bibi PR5)", () => {
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    const s = getSandboxStatus();
    assert.equal(s.optIn, true);
    // sous-checks runtime non remplis → writeEnabled false
    assert.equal(s.writeEnabled, false);
  });
});


describe("admission avec sondes Docker positives", () => {
  it("refuse l'écriture tant que le lifecycle n'a pas acquis son verrou", async () => {
    const project = await makeProject("lifecycle-non-initialise");
    const bin = join(TMP, "fake-docker-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\n[ \"$1\" = info ] && printf '[\"name=rootless\"]\\n'\nexit 0\n", { mode: 0o700 });
    const savedPath = process.env.PATH;
    const savedHost = process.env.DOCKER_HOST;
    process.env.PATH = bin;
    process.env.DOCKER_HOST = "unix:///run/user/1000/boby-build-test/fixture/docker.sock";
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    try {
      const status = getSandboxStatus();
      assert.equal(status.dockerAvailable, true);
      assert.equal(status.dockerRootless, true);
      assert.equal(status.workspaceImageAvailable, true);
      assert.equal(status.lifecycleReady, false);
      assert.equal(status.writeEnabled, false);
      assert.throws(() => assertWriteAllowed({ project }),
        (error: unknown) => error instanceof WriteRefusedError &&
          error.reason === "runtime lifecycle non prêt ou identité daemon modifiée");
    } finally {
      if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
      if (savedHost === undefined) delete process.env.DOCKER_HOST; else process.env.DOCKER_HOST = savedHost;
    }
  });
});

describe("preuve rootless donnée par le daemon, jamais par le chemin du socket", () => {
  it("refuse un daemon root derrière un socket qui ressemble à du rootless (Docker Desktop)", async () => {
    const project = await makeProject("socket-trompeur");
    const bin = join(TMP, "fake-docker-desktop-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\n[ \"$1\" = info ] && printf '[\"name=seccomp,profile=builtin\",\"name=cgroupns\"]\\n'\nexit 0\n", { mode: 0o700 });
    const savedPath = process.env.PATH;
    const savedHost = process.env.DOCKER_HOST;
    process.env.PATH = bin;
    process.env.DOCKER_HOST = "unix:///Users/bibi/.docker/run/docker.sock";
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    try {
      const status = getSandboxStatus();
      assert.equal(status.dockerAvailable, true);
      assert.equal(status.dockerRootless, false);
      assert.equal(status.writeEnabled, false);
      assert.throws(() => assertWriteAllowed({ project }),
        (error: unknown) => error instanceof WriteRefusedError && /rootless requis/.test(error.reason));
    } finally {
      if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
      if (savedHost === undefined) delete process.env.DOCKER_HOST; else process.env.DOCKER_HOST = savedHost;
    }
  });
});
