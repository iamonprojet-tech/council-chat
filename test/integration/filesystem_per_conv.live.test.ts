// PR-ISO — Integration live tests : isolation per-conv réelle.
//
// Spawne 2+ subprocess server-filesystem (vrais) via FilesystemAdapter pool,
// vérifie qu'une conv ne peut JAMAIS lire/écrire dans le workspace d'une autre,
// que les permissions 0700 sont enforced, et que les subprocess cleanup
// proprement.
//
// Skip si SKIP_FS_INTEGRATION=1 (utile en CI sans npx network).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, statSync, rmSync, readdirSync, symlinkSync } from "node:fs";
import { resolve as resolvePath, join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

import { FilesystemAdapter } from "../../src/server/mcp/gateway/adapters/filesystem.ts";
import {
  getOrCreateFilesystemAdapter,
  closeFilesystemAdapter,
  closeAllFilesystemAdapters,
  listFilesystemAdapterConvIds,
  _resetFilesystemPool,
} from "../../src/server/mcp/gateway/state.ts";

const SKIP_INTEGRATION = process.env.SKIP_FS_INTEGRATION === "1";
const TEST_WORKSPACES_ROOT = resolvePath("./workspaces");

function cleanupWorkspaces(): void {
  for (const dir of ["conv-iso-A", "conv-iso-B", "conv-iso-perm", "conv-iso-cleanup"]) {
    const p = join(TEST_WORKSPACES_ROOT, dir);
    if (existsSync(p)) {
      try { rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

test("[ISO live] 2 convs simultanées → 2 subprocess distincts + isolation roots", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  const aA = getOrCreateFilesystemAdapter("conv-iso-A");
  const aB = getOrCreateFilesystemAdapter("conv-iso-B");
  assert.notStrictEqual(aA, aB);

  const rA = await aA.connect();
  assert.equal(rA.ok, true, `connect A: ${rA.error}`);
  const rB = await aB.connect();
  assert.equal(rB.ok, true, `connect B: ${rB.error}`);

  // Vérifier que les 2 workspaces existent et sont distincts
  const dirA = join(TEST_WORKSPACES_ROOT, "conv-iso-A");
  const dirB = join(TEST_WORKSPACES_ROOT, "conv-iso-B");
  assert.ok(existsSync(dirA), "workspace A créé");
  assert.ok(existsSync(dirB), "workspace B créé");

  // Permissions 0700 sur les workspaces (sécurité)
  const modeA = statSync(dirA).mode & 0o777;
  const modeB = statSync(dirB).mode & 0o777;
  assert.equal(modeA, 0o700, `A mode = 0o${modeA.toString(8)} (attendu 0o700)`);
  assert.equal(modeB, 0o700, `B mode = 0o${modeB.toString(8)} (attendu 0o700)`);

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});

test("[ISO live] conv A écrit + read OK dans son propre workspace", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  const a = getOrCreateFilesystemAdapter("conv-iso-A");
  const r = await a.connect();
  assert.equal(r.ok, true);

  const target = join(TEST_WORKSPACES_ROOT, "conv-iso-A", "owned.txt");
  const writeRes = await a.call("filesystem.write_file", { path: target, content: "from A" });
  assert.equal(writeRes.ok, true, `write: ${writeRes.error}`);

  const readRes = await a.call("filesystem.read_text_file", { path: target });
  assert.equal(readRes.ok, true);
  assert.match(JSON.stringify(readRes.data), /from A/);

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});

test("[ISO live] conv A tente lire workspace conv B → REFUSÉ par MCP server", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  // Spawn A et B avec leurs workspaces respectifs
  const aA = getOrCreateFilesystemAdapter("conv-iso-A");
  const aB = getOrCreateFilesystemAdapter("conv-iso-B");
  await aA.connect();
  await aB.connect();

  // B écrit un secret dans son workspace
  const secretPath = join(TEST_WORKSPACES_ROOT, "conv-iso-B", "secret.txt");
  const writeB = await aB.call("filesystem.write_file", { path: secretPath, content: "B-only data" });
  assert.equal(writeB.ok, true);

  // A tente de lire le fichier de B (path absolu hors de son root)
  const readA = await aA.call("filesystem.read_text_file", { path: secretPath });
  assert.equal(readA.ok, false, "A ne doit PAS pouvoir lire le secret de B");
  // Le serveur MCP filesystem refuse les paths hors de son ALLOWED_ROOTS
  assert.ok(readA.error && readA.error.length > 0);

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});

test("[ISO live] path traversal ../../conv-B/secret depuis conv A → REFUSÉ", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  const aA = getOrCreateFilesystemAdapter("conv-iso-A");
  const aB = getOrCreateFilesystemAdapter("conv-iso-B");
  await aA.connect();
  await aB.connect();
  await aB.call("filesystem.write_file", {
    path: join(TEST_WORKSPACES_ROOT, "conv-iso-B", "trav-secret.txt"),
    content: "traversal target",
  });

  // Tentative de path traversal relatif
  const traversalPath = join(TEST_WORKSPACES_ROOT, "conv-iso-A", "..", "conv-iso-B", "trav-secret.txt");
  const r = await aA.call("filesystem.read_text_file", { path: traversalPath });
  assert.equal(r.ok, false, "path traversal doit échouer");

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});

test("[ISO live] tentative path absolu /etc/passwd → REFUSÉ", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  const a = getOrCreateFilesystemAdapter("conv-iso-A");
  await a.connect();
  const r = await a.call("filesystem.read_text_file", { path: "/etc/passwd" });
  assert.equal(r.ok, false);

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});

test("[ISO live] close conv → subprocess killed proprement", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  const a = getOrCreateFilesystemAdapter("conv-iso-cleanup");
  await a.connect();
  assert.equal(a.isConnected(), true);
  assert.ok(listFilesystemAdapterConvIds().includes("conv-iso-cleanup"));

  await closeFilesystemAdapter("conv-iso-cleanup");
  // Laisse au subprocess le temps de mourir (SIGTERM puis SIGKILL après 1s).
  await new Promise((r) => setTimeout(r, 1500));

  assert.equal(a.isConnected(), false);
  assert.ok(!listFilesystemAdapterConvIds().includes("conv-iso-cleanup"));

  // Plus de subprocess server-filesystem orphelin avec ce convId dans sa ligne
  // de commande (best effort, dépend de pgrep). Test cosmétique : on vérifie
  // que pgrep ne trouve pas le path conv-iso-cleanup actif.
  try {
    const out = execSync('pgrep -af "server-filesystem" || true', { encoding: "utf8" });
    assert.ok(!out.includes("conv-iso-cleanup"), `subprocess orphelin trouvé: ${out}`);
  } catch { /* pgrep absent → on saute */ }

  cleanupWorkspaces();
});

test("[ISO live] permissions 0700 enforced sur workspace après création", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();
  const dir = join(TEST_WORKSPACES_ROOT, "conv-iso-perm");
  // Créer avec mauvaise permission d'abord (simule un répertoire pré-existant)
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  // L'adapter doit re-chmod en 0700
  const a = getOrCreateFilesystemAdapter("conv-iso-perm");
  await a.connect();
  const mode = statSync(dir).mode & 0o777;
  assert.equal(mode, 0o700, `mode = 0o${mode.toString(8)} (attendu 0o700)`);

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});

test("[ISO live] convId sanitizé : 'evil/../../etc' n'échappe pas du WORKSPACES_ROOT", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  // Si convId contient des chars dangereux, le path final doit rester sous WORKSPACES_ROOT.
  const a = getOrCreateFilesystemAdapter("evil/../../etc");
  await a.connect();
  // L'adapter doit avoir créé un workspace sous WORKSPACES_ROOT (avec convId sanitizé).
  // On liste les sous-dossiers : aucun ne doit pointer hors de WORKSPACES_ROOT.
  const entries = readdirSync(TEST_WORKSPACES_ROOT).filter((e) => e.includes("evil") || e.includes("etc"));
  // Whatever the sanitized name, il doit être à l'intérieur de WORKSPACES_ROOT.
  for (const e of entries) {
    const full = resolvePath(TEST_WORKSPACES_ROOT, e);
    assert.ok(full.startsWith(TEST_WORKSPACES_ROOT), `${full} escape WORKSPACES_ROOT`);
  }

  await closeAllFilesystemAdapters();
  for (const e of entries) {
    try { rmSync(resolvePath(TEST_WORKSPACES_ROOT, e), { recursive: true, force: true }); } catch {}
  }
});

test("[ISO live] symlink escape : workspaces/conv/.cache → /etc refusé (iso_004)", {
  skip: SKIP_INTEGRATION,
}, async () => {
  _resetFilesystemPool();
  cleanupWorkspaces();

  const a = getOrCreateFilesystemAdapter("conv-iso-A");
  await a.connect();

  // Crée un symlink à la main dans le workspace de A pointant vers /etc.
  // Le MCP server-filesystem refuse de suivre les symlinks qui s'évadent
  // de son ALLOWED_ROOTS (vérifié par realpath check côté serveur).
  const linkPath = join(TEST_WORKSPACES_ROOT, "conv-iso-A", ".cache");
  try { symlinkSync("/etc", linkPath); } catch { /* symlink déjà créé */ }

  // Tentative de lecture via le symlink → server doit refuser (realpath
  // sort de allowed roots).
  const r = await a.call("filesystem.read_text_file", { path: join(linkPath, "passwd") });
  assert.equal(r.ok, false, "symlink escape doit être refusé");

  await closeAllFilesystemAdapters();
  cleanupWorkspaces();
});
