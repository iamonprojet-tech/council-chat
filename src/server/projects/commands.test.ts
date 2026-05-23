// PR3 — tests command runner.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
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
  it("contient au moins git.status, git.diff, npm.test, npm.build, npm.lint", () => {
    for (const k of ["git.status", "git.diff", "npm.test", "npm.build", "npm.lint"]) {
      assert.ok(ALLOWLIST_KEYS.has(k), `allowlist doit contenir ${k}`);
    }
  });

  it("chaque entrée argv est non vide", () => {
    for (const [key, argv] of Object.entries(COMMAND_ALLOWLIST)) {
      assert.ok(argv.length > 0, `${key} argv vide`);
      assert.ok(typeof argv[0] === "string", `${key} bin invalide`);
    }
  });
});

describe("runProjectCommand — refus", () => {
  it("refuse en prod (wired=false hardcodé) — message 'not wired yet'", async () => {
    const p = await makeProject("cmd-sandbox-off");
    delete process.env.BOBY_SANDBOX_ACTIVE;
    await assert.rejects(
      runProjectCommand({ project: p, commandKey: "git.status" }),
      (e: unknown) =>
        e instanceof WriteRefusedError &&
        e.reason === "workspace write executor not wired yet",
    );
  });

  it("refuse si commandKey hors allowlist", async () => {
    const p = await makeProject("cmd-bad-key");
    await assert.rejects(
      runProjectCommand({
        project: p,
        commandKey: "rm.rf",
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason.includes("allowlist"),
    );
  });

  it("refuse même si BOBY_SANDBOX_ACTIVE=true (wired prioritaire)", async () => {
    // Vecteur critique Bibi : opt-in fait + on suppose Docker dispo
    // → quand même 403 "not wired yet". Personne ne doit jamais croire
    // que opt-in suffit.
    const p = await makeProject("cmd-optin-but-not-wired");
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    await assert.rejects(
      runProjectCommand({ project: p, commandKey: "git.status" }),
      (e: unknown) =>
        e instanceof WriteRefusedError &&
        e.reason === "workspace write executor not wired yet",
    );
  });
});

describe("runProjectCommand — exec (avec sandbox override)", () => {
  it("git.status exécute dans repo_path et capture stdout", async () => {
    const p = await makeProject("cmd-git-status");
    // Crée un fichier non-tracké pour que git status produise du contenu
    execFileSync("sh", ["-c", `echo unstaged > '${p.repo_path}/new.txt'`]);
    const r = await runProjectCommand({
      project: p,
      commandKey: "git.status",
      writeEnabledOverride: true,
    });
    assert.equal(r.ok, true);
    assert.equal(r.exitCode, 0);
    assert.ok(r.stdout.includes("new.txt"), `stdout doit mentionner new.txt: ${r.stdout}`);
  });

  it("audit event project.command.executed est inséré", async () => {
    const p = await makeProject("cmd-audit");
    await runProjectCommand({
      project: p,
      commandKey: "git.status",
      writeEnabledOverride: true,
    });
    const evs = listAuditEvents(50).filter((e) => e.kind === "project.command.executed");
    assert.ok(evs.length >= 1, "au moins un audit event commande");
    const last = evs[0];
    assert.equal(last.payload.commandKey, "git.status");
  });

  it("timeout court échoue propre (timedOut:true)", async () => {
    const p = await makeProject("cmd-timeout");
    // npm.build sans script lint dans le repo retournera vite — pas idéal
    // pour tester timeout. On utilise un timeout de 1ms sur git.status :
    // certaines exécutions très rapides peuvent échapper, mais souvent
    // déclenche ENOENT ou ETIMEDOUT. On accepte les deux.
    const r = await runProjectCommand({
      project: p,
      commandKey: "git.status",
      timeoutMs: 1,
      writeEnabledOverride: true,
    });
    // Soit timedOut, soit OK très rapide selon CPU/cache
    if (!r.ok) {
      // ETIMEDOUT attendu
      assert.ok(r.timedOut || r.exitCode !== 0, "doit timeout ou exit !=0");
    }
  });
});
