// Allowlist executor (executor_allowed_roots) — add / remove / prune.
//
// Régression : smoke.ts ajoutait une racine /tmp éphémère sans jamais la
// retirer → fuite permanente dans le setting persistant (confused-deputy
// latent + pollution). removeAllowedRoot + pruneMissingAllowedRoots ferment ça.

import { strict as assert } from "node:assert";
import { describe, it, before } from "node:test";
import { mkdtempSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// DB temporaire AVANT import db.ts (isolation : ne touche jamais la base prod).
const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-allowlist-unit-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const dbMod = await import("../../src/server/db.ts");
const exec = await import("../../src/server/executor.ts");

function rootsSetting(): string[] {
  return (dbMod.getSetting("executor_allowed_roots") || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

describe("executor allowlist add/remove", () => {
  before(() => {
    dbMod.setSetting("executor_allowed_roots", "");
  });

  it("addAllowedRoot ajoute le chemin résolu, sans doublon", () => {
    exec.addAllowedRoot(TMP_DIR);
    exec.addAllowedRoot(TMP_DIR); // idempotent
    assert.deepEqual(rootsSetting(), [resolve(TMP_DIR)]);
  });

  it("removeAllowedRoot retire exactement ce chemin", () => {
    exec.removeAllowedRoot(TMP_DIR);
    assert.equal(rootsSetting().includes(resolve(TMP_DIR)), false);
  });

  it("removeAllowedRoot est un no-op si le chemin est absent", () => {
    const before = rootsSetting();
    exec.removeAllowedRoot("/tmp/jamais-ajoute-xyz");
    assert.deepEqual(rootsSetting(), before);
  });

  it("removeAllowedRoot retire une entrée d'un setting joint par ':' (tokenisation partagée)", () => {
    const a = resolve(TMP_DIR);
    const b = "/tmp/autre-racine-xyz";
    dbMod.setSetting("executor_allowed_roots", `${a}:${b}`); // format ':' (style env)
    exec.removeAllowedRoot(a);
    assert.deepEqual(rootsSetting(), [b]); // a retiré malgré le séparateur ':'
  });
});

describe("pruneMissingAllowedRoots", () => {
  it("retire les racines mortes (realpath échoue) et garde les vivantes", () => {
    const dead = "/tmp/boby-sandbox-test-DEADBEEF-" + "nonexistent";
    dbMod.setSetting("executor_allowed_roots", [resolve(TMP_DIR), dead].join("\n"));

    const removed = exec.pruneMissingAllowedRoots();

    assert.deepEqual(removed, [dead]);
    assert.deepEqual(rootsSetting(), [resolve(TMP_DIR)]);
  });

  it("no-op (aucun retrait) quand toutes les racines existent", () => {
    dbMod.setSetting("executor_allowed_roots", resolve(TMP_DIR));
    const removed = exec.pruneMissingAllowedRoots();
    assert.deepEqual(removed, []);
    assert.deepEqual(rootsSetting(), [resolve(TMP_DIR)]);
  });

  it("GARDE une racine temporairement inaccessible (EACCES) — ne purge que ENOENT", { skip: process.getuid && process.getuid() === 0 ? "root contourne les perms" : false }, () => {
    // Parent non-exécutable → realpath(child) échoue en EACCES (≠ ENOENT).
    const locked = join(TMP_DIR, "locked");
    const inner = join(locked, "inner");
    mkdirSync(inner, { recursive: true });
    chmodSync(locked, 0o000);
    try {
      dbMod.setSetting("executor_allowed_roots", resolve(inner));
      const removed = exec.pruneMissingAllowedRoots();
      assert.deepEqual(removed, []); // EACCES ⇒ conservé (pourrait revenir)
      assert.deepEqual(rootsSetting(), [resolve(inner)]);
    } finally {
      chmodSync(locked, 0o700); // restaure pour le cleanup tmp
    }
  });
});
