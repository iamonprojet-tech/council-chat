import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  resolvedE2eOutDirGuard,
  validateE2eWebDist,
  validateReleaseWebDist,
} from "../../vite.config.ts";

const scratchRoots: string[] = [];

function scratch(prefix: string): string {
  const root = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), prefix)));
  scratchRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("validateReleaseWebDist n'accepte qu'un web-dist de build release jetable", () => {
  const parent = scratch("boby-release-");
  const dist = join(parent, "web-dist");
  mkdirSync(dist, { mode: 0o700 });
  assert.equal(validateReleaseWebDist(dist), dist);

  assert.throws(() => validateReleaseWebDist("dist/web"), /BOBY_RELEASE_WEB_DIST doit être absolu/);
  assert.throws(
    () => validateReleaseWebDist(join(parent, "autre")),
    /BOBY_RELEASE_WEB_DIST doit être le web-dist d’une build release jetable/,
  );
  const foreign = scratch("boby-e2e-");
  mkdirSync(join(foreign, "web-dist"), { mode: 0o700 });
  assert.throws(
    () => validateReleaseWebDist(join(foreign, "web-dist")),
    /BOBY_RELEASE_WEB_DIST doit être le web-dist d’une build release jetable/,
  );
});

test("validateReleaseWebDist refuse une racine de build inscriptible par un tiers", () => {
  const parent = scratch("boby-release-");
  const dist = join(parent, "web-dist");
  mkdirSync(dist, { mode: 0o700 });
  chmodSync(parent, 0o777);
  assert.throws(() => validateReleaseWebDist(dist), /racine build release non fiable/);
  chmodSync(parent, 0o770);
  assert.throws(() => validateReleaseWebDist(dist), /racine build release non fiable/);
  chmodSync(parent, 0o755);
  assert.equal(validateReleaseWebDist(dist), dist);
  chmodSync(parent, 0o700);
  assert.equal(validateReleaseWebDist(dist), dist);
  // La sortie elle-même reste soumise à la garde 0700 stricte.
  chmodSync(dist, 0o750);
  assert.throws(
    () => validateReleaseWebDist(dist),
    /BOBY_RELEASE_WEB_DIST doit être un répertoire réel privé détenu par le processus/,
  );
});

test("validateE2eWebDist refuse un laboratoire redirigé ou hors tmp", () => {
  const parent = scratch("boby-e2e-");
  const dist = join(parent, "web-dist");
  mkdirSync(dist, { mode: 0o700 });
  assert.equal(validateE2eWebDist(dist), dist);
  assert.throws(() => validateE2eWebDist("web-dist"), /BOBY_E2E_WEB_DIST doit être absolu/);

  const alias = scratch("boby-e2e-");
  symlinkSync(dist, join(alias, "web-dist"), "dir");
  assert.throws(
    () => validateE2eWebDist(join(alias, "web-dist")),
    /BOBY_E2E_WEB_DIST doit être un répertoire réel privé détenu par le processus/,
  );
});

test("resolvedE2eOutDirGuard compare la sortie Vite finale, relative ou absolue", () => {
  const expected = "/tmp/boby-e2e-lab/web-dist";
  const plugin = resolvedE2eOutDirGuard(expected);
  assert.equal(plugin.name, "boby:resolved-e2e-outdir-guard");
  const configResolved = plugin.configResolved as (config: unknown) => void;

  configResolved({ root: "/tmp/boby-e2e-lab", build: { outDir: expected } });
  // Sortie relative à la racine Vite : elle doit être résolue avant comparaison.
  configResolved({ root: "/tmp/boby-e2e-lab", build: { outDir: "web-dist" } });
  assert.throws(
    () => configResolved({ root: "/ailleurs", build: { outDir: "web-dist" } }),
    /la sortie Vite finale diverge du laboratoire E2E validé/,
  );
  assert.throws(
    () => configResolved({ root: "/tmp/boby-e2e-lab", build: { outDir: "/tmp/autre/web-dist" } }),
    /la sortie Vite finale diverge du laboratoire E2E validé/,
  );
});

test("la configuration Vite refuse un laboratoire réellement aliasé vers dist/web", () => {
  const repo = realpathSync.native(join(import.meta.dirname, "../.."));
  const distRoot = join(repo, "dist");
  const deployable = join(distRoot, "web");
  const labRoot = scratch("boby-e2e-");
  const labDist = join(labRoot, "web-dist");
  mkdirSync(labDist, { mode: 0o700 });

  const distRootExisted = existsSync(distRoot);
  assert.equal(existsSync(deployable), false, "le clone de gate doit garder dist/web jetable");
  mkdirSync(distRoot, { recursive: true });
  symlinkSync(labDist, deployable, "dir");
  try {
    const env: Record<string, string> = {
      PATH: "/usr/bin:/bin",
      NODE_ENV: "test",
      BOBY_E2E_WEB_DIST: labDist,
      // macOS : tmpdir() dépend de TMPDIR ; sans lui l'enfant comparerait à /tmp.
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    };
    if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "-e", "import('./vite.config.ts')"],
      { cwd: repo, encoding: "utf8", env },
    );
    assert.notEqual(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stderr, /la build E2E ne peut pas cibler dist\/web/);
  } finally {
    if (existsSync(deployable) && readlinkSync(deployable) === labDist) unlinkSync(deployable);
    if (!distRootExisted && existsSync(distRoot)) rmdirSync(distRoot);
  }
});

test("le proxy API et WebSocket utilise le même port que le serveur", async () => {
  const { loadConfigFromFile } = await import("vite");
  const original = process.env.COUNCIL_PORT;
  try {
    for (const [value, port] of [[undefined, "8787"], ["19231", "19231"]] as const) {
      if (value === undefined) delete process.env.COUNCIL_PORT;
      else process.env.COUNCIL_PORT = value;
      const loaded = await loadConfigFromFile({ command: "serve", mode: "development" }, "vite.config.ts");
      assert.equal(loaded?.config.server?.proxy?.["/api"], "http://127.0.0.1:" + port);
      assert.deepEqual(loaded?.config.server?.proxy?.["/ws"], { target: "ws://127.0.0.1:" + port, ws: true });
    }
  } finally {
    if (original === undefined) delete process.env.COUNCIL_PORT;
    else process.env.COUNCIL_PORT = original;
  }
});
