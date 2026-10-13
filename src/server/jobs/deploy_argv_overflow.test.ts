// `readJobDiff` construit un argv à partir de la liste des fichiers untracked
// du worktree. Au-delà d'ARG_MAX, `spawnSync` échoue AVANT d'exécuter Git :
// `res.stdout`/`res.stderr` valent alors `undefined` et non un Buffer. Ce test
// exerce cette normalisation réelle et fige le comportement observable.
//
// Destination finale : src/server/jobs/deploy_argv_overflow.test.ts
// (l'import ci-dessous redevient "./deploy.ts").

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { readJobDiff } from "./deploy.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_PATH_MAX = linuxOnly("PATH_MAX 4096 et ARG_MAX Linux (macOS : PATH_MAX 1024)");

const GIT = "/usr/bin/git";

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync(GIT, args, {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: join(cwd, ".test-home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Boby Test",
      GIT_AUTHOR_EMAIL: "boby-test@invalid",
      GIT_COMMITTER_NAME: "Boby Test",
      GIT_COMMITTER_EMAIL: "boby-test@invalid",
    },
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}

/**
 * Limite réelle de l'hôte pour argv+envp. Sous Linux elle dérive de
 * `RLIMIT_STACK` (≈ `ulimit -s` / 4) : la coder en dur rendrait le test
 * dépendant du `ulimit` du runner. On la lit à l'exécution et on dimensionne la
 * fixture dessus, avec repli sur la valeur POSIX minimale usuelle.
 */
function effectiveArgMax(): number {
  const probe = spawnSync("/usr/bin/getconf", ["ARG_MAX"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const parsed = Number(probe.stdout?.trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 2 * 1024 * 1024;
}

describe("readJobDiff — argv untracked au-delà d'ARG_MAX", () => {
  it("reste fail-open borné quand l'intent-to-add ne peut pas être lancé", LINUX_PATH_MAX, () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-deploy-argv-")));
    try {
      mkdirSync(root, { recursive: true });
      git(root, ["init", "-q", "-b", "main"]);
      git(root, ["config", "user.name", "Boby Test"]);
      git(root, ["config", "user.email", "boby-test@invalid"]);
      git(root, ["config", "core.ignoreCase", "false"]);
      git(root, ["config", "core.fileMode", "true"]);
      writeFileSync(join(root, "tracked.txt"), "avant\n");
      git(root, ["add", "-A"]);
      git(root, ["commit", "-qm", "base"]);

      // Chemins profonds mais toujours sous PATH_MAX (4096), pour atteindre
      // ARG_MAX avec le moins de fichiers possible.
      let deep = root;
      for (let level = 0; level < 24; level += 1) deep = join(deep, "d".repeat(120));
      mkdirSync(deep, { recursive: true });
      const pathBytes = Buffer.byteLength(join(deep, "f00000.txt")) + 1;
      assert.ok(pathBytes < 4096, "un chemin de fixture doit rester sous PATH_MAX");
      // 60 % de marge au-dessus de la limite mesurée de l'hôte : le test ne
      // dépend plus du `ulimit -s` du runner.
      const fileCount = Math.ceil((effectiveArgMax() * 1.6) / pathBytes);
      for (let index = 0; index < fileCount; index += 1) {
        writeFileSync(join(deep, `f${String(index).padStart(5, "0")}.txt`), "x\n");
      }
      writeFileSync(join(root, "tracked.txt"), "après\n");

      // Précondition explicite : sans elle, un hôte à ARG_MAX élevé rendrait le
      // test vert sans jamais exercer le repli visé.
      assert.ok(
        fileCount * pathBytes > effectiveArgMax(),
        "la fixture doit réellement dépasser ARG_MAX",
      );

      const diff = readJobDiff(root, 64 * 1024);

      // La modification suivie reste visible…
      assert.match(diff, /tracked\.txt/);
      // …mais aucun des untracked n'a pu être présenté : l'échec de spawn est
      // absorbé (allowFail), il n'est pas remonté à l'appelant.
      assert.equal(diff.includes("f00000.txt"), false);
      // Et surtout : aucun intent-to-add partiel n'a été écrit dans l'index
      // réel, donc le worktree reste exactement dans l'état d'avant l'appel.
      assert.equal(git(root, ["diff", "--cached", "--name-only"]), "");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
