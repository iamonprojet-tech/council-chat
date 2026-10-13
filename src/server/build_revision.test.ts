import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { buildRevision, _resetBuildRevisionForTest } from "./build_revision.ts";

const revision = createHash("sha1").update("revision contract fixture").digest("hex");
const newer = createHash("sha1").update("newer revision contract fixture").digest("hex");

test("révision servie : environnement, checkout, worktree et cache", async (t) => {
  const cwd = process.cwd();
  const original = process.env.BOBY_COMMIT_SHA;
  const root = mkdtempSync(join(tmpdir(), "boby-build-revision-"));
  delete process.env.BOBY_COMMIT_SHA;
  t.after(() => {
    process.chdir(cwd);
    if (original === undefined) delete process.env.BOBY_COMMIT_SHA;
    else process.env.BOBY_COMMIT_SHA = original;
    _resetBuildRevisionForTest();
    rmSync(root, { recursive: true, force: true });
  });

  function fixture(name: string, files: Record<string, string>) {
    const directory = join(root, name);
    mkdirSync(directory, { recursive: true });
    for (const [path, content] of Object.entries(files)) {
      const target = join(directory, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    process.chdir(directory);
    delete process.env.BOBY_COMMIT_SHA;
    _resetBuildRevisionForTest();
    return directory;
  }

  await t.test("un artefact hors Git fournit sa révision explicite et la garde en cache", () => {
    fixture("artifact", {});
    process.env.BOBY_COMMIT_SHA = ` ${revision}\n`;
    assert.equal(buildRevision(), revision);
    process.env.BOBY_COMMIT_SHA = newer;
    assert.equal(buildRevision(), revision);
    _resetBuildRevisionForTest();
    assert.equal(buildRevision(), newer);
  });

  await t.test("un checkout normal et une HEAD détachée identifient leur contenu", () => {
    fixture("checkout", { ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": `${revision}\n` });
    process.env.BOBY_COMMIT_SHA = "invalid revision";
    assert.equal(buildRevision(), revision);
    fixture("detached", { ".git/HEAD": `${newer}\n` });
    assert.equal(buildRevision(), newer);
  });

  await t.test("les refs d'un worktree sont cherchées dans son répertoire commun", () => {
    fixture("worktree", {
      ".git": "gitdir: metadata/worktrees/candidate\n",
      "metadata/worktrees/candidate/HEAD": "ref: refs/heads/release\n",
      "metadata/worktrees/candidate/commondir": "../..\n",
      "metadata/refs/heads/release": `${revision}\n`,
    });
    assert.equal(buildRevision(), revision);
  });

  await t.test("les refs compactées restent lisibles après git pack-refs", () => {
    fixture("packed", {
      ".git/HEAD": "ref: refs/heads/release\n",
      ".git/packed-refs": `# pack-refs with: peeled\n${newer} refs/heads/other\ninvalid refs/heads/release\n${revision} refs/heads/release\n`,
    });
    assert.equal(buildRevision(), revision);
    fixture("packed-worktree", {
      ".git": "gitdir: metadata/worktrees/candidate\n",
      "metadata/worktrees/candidate/HEAD": "ref: refs/heads/release\n",
      "metadata/worktrees/candidate/commondir": "../..\n",
      "metadata/packed-refs": `${newer} refs/heads/release\n`,
    });
    assert.equal(buildRevision(), newer);
  });

  await t.test("des métadonnées absentes ou invalides n'inventent aucune révision", () => {
    for (const [name, files] of Object.entries<Record<string, string>>({
      absent: {},
      pointer: { ".git": "not a gitdir pointer" },
      missingHead: { ".git/config": "" },
      invalidHead: { ".git/HEAD": "not a commit" },
      missingRef: { ".git/HEAD": "ref: refs/heads/absent\n" },
      invalidRef: { ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": "invalid" },
      invalidPacked: { ".git/HEAD": "ref: refs/heads/main\n", ".git/packed-refs": "invalid refs/heads/main\n" },
      unreadableHead: { ".git/HEAD/child": "directory instead of HEAD" },
    })) {
      fixture(name, files);
      assert.equal(buildRevision(), null, name);
    }
  });

  await t.test("une révision indéterminée reste honnêtement null jusqu'à un nouveau chargement", () => {
    const directory = fixture("cached-null", {});
    assert.equal(buildRevision(), null);
    mkdirSync(join(directory, ".git"));
    writeFileSync(join(directory, ".git/HEAD"), revision);
    assert.equal(buildRevision(), null);
    _resetBuildRevisionForTest();
    assert.equal(buildRevision(), revision);
  });
});
