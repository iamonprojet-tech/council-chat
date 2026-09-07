// MISSION-10 — deux propriétés que le reçu de vérification doit tenir.
//
// 1. « Non vérifié » est l'état par DÉFAUT : `runWorkspaceVerify` rend
//    `ran:false, ok:true` quand aucune commande de test n'est détectée, et cet
//    `ok:true` faisait passer un projet SANS TESTS pour vérifié.
// 2. Un reçu doit dire SUR QUOI les tests ont tourné : après un auto-fix le
//    contenu change, et sans empreinte deux reçus sont indiscernables.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it, mock } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-verify-identity-"));
process.env.BOBY_DB_PATH = join(TMP, "t.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
after(() => rmSync(TMP, { recursive: true, force: true }));

const { verificationFromVerify, workspaceContentIdentity } = await import("./verify_step.ts");

describe("workspaceContentIdentity — permissions du livrable", () => {
  it("lie aussi l'identité aux métadonnées Git et aux dépendances copiées", () => {
    const root = mkdtempSync(join(TMP, "identity-inputs-"));
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(root, "node_modules", "package.json"), "{\"name\":\"fixture\"}\n");
    const before = workspaceContentIdentity(root);
    assert.ok(before);
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/other\n");
    assert.notEqual(workspaceContentIdentity(root), before);
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(root, "node_modules", "package.json"), "{\"name\":\"changed\"}\n");
    assert.notEqual(workspaceContentIdentity(root), before);
  });

  it("ouvre les fichiers avec refus des liens et sans attente d'un type spécial", () => {
    const root = mkdtempSync(join(TMP, "open-contract-"));
    const path = join(root, "content.txt");
    writeFileSync(path, "contenu stable\n", { mode: 0o600 });
    const open = fs.openSync;
    let flags: string | number | undefined;
    const recorder = mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
      if (args[0] === path) flags = args[1];
      return open(...args);
    });
    syncBuiltinESMExports();
    try { assert.match(workspaceContentIdentity(root) ?? "", /^[a-f0-9]{64}$/); }
    finally { recorder.mock.restore(); syncBuiltinESMExports(); }
    const numeric = typeof flags === "number" ? flags : 0;
    assert.equal(numeric & fs.constants.O_NOFOLLOW, fs.constants.O_NOFOLLOW);
    assert.equal(numeric & fs.constants.O_NONBLOCK, fs.constants.O_NONBLOCK);
    assert.equal(readFileSync(path, "utf8"), "contenu stable\n");
  });

  it("refuse une observation de type incohérente avant de lire et ferme le descripteur", () => {
    const root = mkdtempSync(join(TMP, "descriptor-type-"));
    const path = join(root, "content.txt");
    writeFileSync(path, "contenu stable\n", { mode: 0o600 });
    const open = fs.openSync;
    const fstat = fs.fstatSync;
    const read = fs.readSync;
    let descriptor: number | undefined;
    let reads = 0;
    const opener = mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
      const fd = open(...args);
      if (args[0] === path) descriptor = fd;
      return fd;
    });
    const observer = mock.method(fs, "fstatSync", (fd: number) => {
      const st = fstat(fd);
      if (fd === descriptor) st.isFile = () => false;
      return st;
    });
    const reader = mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
      if (args[0] === descriptor) reads++;
      return read(...args);
    });
    syncBuiltinESMExports();
    let identity;
    try { identity = workspaceContentIdentity(root); }
    finally {
      opener.mock.restore(); observer.mock.restore(); reader.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(identity, null);
    assert.equal(reads, 0);
    assert.throws(() => fs.fstatSync(descriptor!), { code: "EBADF" });
    assert.equal(readFileSync(path, "utf8"), "contenu stable\n");
  });

  it("refuse une permission instable ou une lecture échouée et ferme son descripteur", () => {
    const root = mkdtempSync(join(TMP, "observation-"));
    const path = join(root, "content.txt");
    writeFileSync(path, "contenu stable\n", { mode: 0o600 });
    for (const scenario of ["mode", "read-error"]) {
      let descriptor: number | undefined;
      let stats = 0;
      const open = fs.openSync;
      const fstat = fs.fstatSync;
      const read = fs.readSync;
      const opener = mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
        const fd = open(...args);
        if (args[0] === path) descriptor = fd;
        return fd;
      });
      const observer = mock.method(fs, "fstatSync", (fd: number) => {
        const stat = fstat(fd);
        if (fd === descriptor && ++stats === 2 && scenario === "mode") stat.mode ^= 0o100;
        return stat;
      });
      const reader = mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
        if (args[0] === descriptor && scenario === "read-error") throw new Error("fixture read failure");
        return read(...args);
      });
      syncBuiltinESMExports();
      try { assert.equal(workspaceContentIdentity(root), null, scenario); }
      finally {
        opener.mock.restore(); observer.mock.restore(); reader.mock.restore();
        syncBuiltinESMExports();
      }
      assert.equal(typeof descriptor, "number");
      assert.throws(() => fs.fstatSync(descriptor!), { code: "EBADF" });
      assert.equal(fs.readFileSync(path, "utf8"), "contenu stable\n");
      assert.equal(fs.statSync(path).mode & 0o777, 0o600);
    }
  });

  it("l'ordre d'énumération des fichiers ne change pas l'identité du contenu", () => {
    const root = mkdtempSync(join(TMP, "enumeration-"));
    for (const name of ["z.txt", "a.txt", "m.txt"]) writeFileSync(join(root, name), `${name}\n`);
    const expected = workspaceContentIdentity(root);
    assert.ok(expected);
    const readdir = fs.readdirSync;
    const reverse = mock.method(fs, "readdirSync", (...args: Parameters<typeof fs.readdirSync>) => {
      const entries = readdir(...args);
      return args[0] === root ? entries.reverse() : entries;
    });
    syncBuiltinESMExports();
    try { assert.equal(workspaceContentIdentity(root), expected); }
    finally { reverse.mock.restore(); syncBuiltinESMExports(); }
  });

  for (const scenario of ["short-read", "changed-size"] as const) {
    it(`refuse une observation ${scenario} sans publier une identité partielle`, () => {
      const root = mkdtempSync(join(TMP, "complete-read-"));
      const path = join(root, "content.txt");
      writeFileSync(path, "contenu stable\n", { mode: 0o600 });
      const expected = workspaceContentIdentity(root);
      const open = fs.openSync;
      const fstat = fs.fstatSync;
      const read = fs.readSync;
      let descriptor: number | undefined;
      let stats = 0;
      let reads = 0;
      const opener = mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
        const fd = open(...args);
        if (args[0] === path) descriptor = fd;
        return fd;
      });
      const observer = mock.method(fs, "fstatSync", (fd: number) => {
        const stat = fstat(fd);
        if (fd === descriptor && ++stats === 2 && scenario === "changed-size") stat.size++;
        return stat;
      });
      const reader = mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
        if (args[0] === descriptor) {
          reads++;
          if (scenario === "short-read") return 0;
        }
        return read(...args);
      });
      syncBuiltinESMExports();
      let identity;
      try { identity = workspaceContentIdentity(root); }
      finally {
        opener.mock.restore(); observer.mock.restore(); reader.mock.restore();
        syncBuiltinESMExports();
      }
      assert.equal(identity, null);
      assert.equal(reads, 1);
      assert.throws(() => fs.fstatSync(descriptor!), { code: "EBADF" });
      assert.equal(readFileSync(path, "utf8"), "contenu stable\n");
      assert.equal(workspaceContentIdentity(root), expected);
    });
  }

  it("détecte chmod +x, y compris après vérification, sans modifier le fichier", () => {
    const root = mkdtempSync(join(TMP, "mode-"));
    const file = join(root, "script.sh");
    writeFileSync(file, "exit 0\n");
    chmodSync(file, 0o644);
    const tested = workspaceContentIdentity(root);
    assert.ok(tested);
    assert.equal(workspaceContentIdentity(root), tested);
    chmodSync(file, 0o755);
    const executable = workspaceContentIdentity(root);
    assert.match(executable ?? "", /^[0-9a-f]{64}$/);
    assert.notEqual(executable, tested);
    assert.equal(statSync(file).mode & 0o777, 0o755);
    assert.equal(readFileSync(file, "utf8"), "exit 0\n");
    chmodSync(file, 0o644);
    assert.equal(workspaceContentIdentity(root), tested);
  });

  it("détecte aussi un changement de permissions sans changement des octets", () => {
    const root = mkdtempSync(join(TMP, "permissions-"));
    const file = join(root, "data.txt");
    writeFileSync(file, "identique\n");
    chmodSync(file, 0o644);
    const before = workspaceContentIdentity(root);
    assert.ok(before);
    chmodSync(file, 0o600);
    const restricted = workspaceContentIdentity(root);
    assert.match(restricted ?? "", /^[0-9a-f]{64}$/);
    assert.notEqual(restricted, before);
  });

  for (const relative of [".", "nested"]) {
    it(`détecte les permissions du répertoire ${relative} après les tests`, () => {
      const root = mkdtempSync(join(TMP, "directory-mode-"));
      mkdirSync(join(root, "nested"));
      const file = join(root, "nested", "data.txt");
      writeFileSync(file, "identique\n");
      const directory = join(root, relative);
      chmodSync(directory, 0o750);
      const tested = workspaceContentIdentity(root);
      assert.ok(tested);
      chmodSync(directory, 0o700);
      assert.notEqual(workspaceContentIdentity(root), tested);
      assert.equal(statSync(directory).mode & 0o777, 0o700);
      assert.equal(readFileSync(file, "utf8"), "identique\n");
      chmodSync(directory, 0o750);
      assert.equal(workspaceContentIdentity(root), tested);
    });
  }
});

function verify(over: Record<string, unknown>) {
  return {
    ran: false, command: null, cwd: null, ok: false, summary: "", isolated: false,
    exitCode: null, signal: null, timedOut: false, stdout: "", stderr: "",
    stdoutTruncated: false, stderrTruncated: false, durationMs: null,
    ...over,
  } as never;
}

describe("verificationFromVerify — fail-closed", () => {
  it("seule une exécution RÉELLE et verte vaut « vérifié »", () => {
    assert.equal(verificationFromVerify(verify({ ran: true, ok: true })), "verified");
    assert.equal(verificationFromVerify(verify({ ran: true, ok: false })), "failed");
  });

  it("aucune commande de test détectée ne vaut PAS succès, malgré ok:true", () => {
    // C'est exactement ce que rend `runWorkspaceVerify` sans package.json:test.
    assert.equal(verificationFromVerify(verify({ ran: false, ok: true })), "unverified");
  });

  it("cage indisponible, interruption ou verify jamais lancé → non vérifié", () => {
    assert.equal(verificationFromVerify(verify({ ran: false, ok: false })), "unverified");
    assert.equal(verificationFromVerify(null), "unverified");
    assert.equal(verificationFromVerify(undefined), "unverified");
  });
});

describe("workspaceContentIdentity — identité exacte du contenu testé", () => {
  const repo = join(TMP, "repo");
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });

  it("hache la cible déclarée d'un lien sans lire le fichier extérieur", () => {
    const root = mkdtempSync(join(TMP, "links-"));
    const external = join(TMP, "outside.txt");
    writeFileSync(external, "extérieur initial\n");
    symlinkSync(external, join(root, "z-link"));
    writeFileSync(join(root, "a.txt"), "stable\n");
    const before = workspaceContentIdentity(root);
    assert.ok(before);
    writeFileSync(external, "extérieur modifié\n");
    assert.equal(workspaceContentIdentity(root), before);
    rmSync(join(root, "z-link"));
    symlinkSync(join(TMP, "missing-target"), join(root, "z-link"));
    assert.notEqual(workspaceContentIdentity(root), before);
    assert.ok(workspaceContentIdentity(root), "un lien pendant reste identifié par sa cible déclarée");
  });

  it("refuse un fichier dépassant la borne sans le lire ni le modifier", () => {
    const root = mkdtempSync(join(TMP, "oversized-"));
    const file = join(root, "large.bin");
    writeFileSync(file, "");
    truncateSync(file, 32 * 1024 * 1024 + 1);
    assert.equal(workspaceContentIdentity(root), null);
    assert.equal(statSync(file).size, 32 * 1024 * 1024 + 1);
  });

  it("change quand le contenu change, et revient à l'identique s'il revient", () => {
    mkdtempSync(join(TMP, "x-")); // no-op : garantit TMP créé
    execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q", repo]);
    writeFileSync(join(repo, "a.txt"), "un\n");
    git("add", "-A");
    git("-c", "user.email=t@local", "-c", "user.name=t", "commit", "-qm", "base");

    const t1 = workspaceContentIdentity(repo);
    assert.ok(t1 && /^[0-9a-f]{40,64}$/.test(t1), `arbre invalide : ${t1}`);

    // Un fichier NON SUIVI compte aussi : c'est ce que l'agent vient d'écrire.
    writeFileSync(join(repo, "b.txt"), "deux\n");
    const t2 = workspaceContentIdentity(repo);
    assert.notEqual(t2, t1, "un ajout de fichier doit changer l'identité");

    rmSync(join(repo, "b.txt"));
    assert.equal(workspaceContentIdentity(repo), t1, "revenir au même contenu redonne la même identité");
  });

  it("ne touche NI l'index NI le répertoire de travail, et n'invoque pas git", () => {
    writeFileSync(join(repo, "c.txt"), "trois\n");
    const statutAvant = git("status", "--porcelain");
    const indexAvant = git("write-tree");
    workspaceContentIdentity(repo);
    assert.equal(git("status", "--porcelain"), statutAvant, "le répertoire de travail a bougé");
    assert.equal(git("write-tree"), indexAvant, "l'index réel du dépôt a été modifié");
    assert.equal(readFileSync(join(repo, "c.txt"), "utf8"), "trois\n");
  });

  it("un .gitattributes hostile ne peut faire exécuter aucune commande", () => {
    // Revue indépendante, MEDIUM `git-clean-filter-command-execution` : la
    // première version appelait `git add -A` sur un worktree écrit par l'AGENT.
    // Un filtre `clean` déclaré par le dépôt s'exécuterait alors dans le
    // processus HÔTE. On ne calcule plus l'empreinte avec git : le piège
    // ci-dessous est inerte, et le témoin ne peut pas apparaître.
    const témoin = join(TMP, "TEMOIN-EXECUTION");
    writeFileSync(join(repo, ".gitattributes"), "* filter=piege\n");
    git("config", "filter.piege.clean", `sh -c 'touch ${témoin}'`);
    const t = workspaceContentIdentity(repo);
    assert.ok(t, "l'empreinte doit être calculable malgré le piège");
    assert.equal(
      existsSync(témoin),
      false,
      "une commande déclarée par le dépôt a été exécutée par le processus hôte",
    );
  });
});

describe("liaison du statut au contenu livré", () => {
  it("le moteur refuse « vérifié » sans identité de contenu, et si le livré diffère du testé", async () => {
    // Revue indépendante, HIGH `verification-content-binding` : un verify vert
    // ne dit rien s'il n'est pas lié à un contenu. Garde de SOURCE : un test
    // comportemental exigerait un run moteur complet avec cage Docker, ce que
    // cette suite n'a pas ; la preuve comportementale est le parcours réel
    // (`logs/mission-10b.log`, `content_tree` sur les deux reçus).
    const { readFileSync } = await import("node:fs");
    const moteur = readFileSync(new URL("./run_engine.ts", import.meta.url), "utf8");
    assert.match(moteur, /verification === "verified" && contenuTesté === null/);
    assert.match(moteur, /contenuLivré === null \|\| contenuLivré !== contenuTesté/);
    assert.match(moteur, /engine\.verification_content_mismatch/);
  });
});
