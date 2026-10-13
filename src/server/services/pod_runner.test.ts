// Tests pour PodRunner — couvre l'exécution shell locale (via sshBin="bash")
// pour valider l'orchestration sans dépendre d'un vrai SSH.
//
// Limite : on n'exécute pas stopVllm() en local — son `pkill -f '…'` matche
// la commande bash elle-même (qui contient le pattern), ce qui SIGTERM le
// shell. C'est purement un artefact du mode test, pas un bug.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { PodRunner } from "./pod_runner.ts";

describe("PodRunner — exécution locale via sshBin=bash", () => {
  it("ping() exécute `echo ok` et retourne true sur exit 0", async () => {
    const runner = new PodRunner({ sshAlias: "ignored", sshBin: "bash" });
    const ok = await runner.ping();
    assert.equal(ok, true);
  });

  it("stream() collecte les lignes stdout ET reste appelable après close (eager capture)", async () => {
    // On exploite ping() en re-mockant le sshBin pour exécuter un echo
    // multi-lignes. La méthode bypass : on appelle PodRunner.ping() qui
    // utilise spawnSsh("echo ok") — pour multi-lignes, on construit
    // manuellement via une commande type "printf 'a\nb\nc\n'".
    // Comme ping() ne permet pas de pattern arbitraire, on utilise plutôt
    // pushClassroom() qui spawn `bash <script> <alias>` — le script
    // n'existe pas dans le test (sauf chez Bibi sur le repo réel), mais
    // bash retournera un exit != 0 sans rien stream. On vérifie surtout
    // que le pattern eager-capture ne crashe pas.
    const runner = new PodRunner({
      sshAlias: "ignored",
      sshBin: "bash",
      repoRoot: "/nonexistent-test-root",
    });
    const handle = runner.pushClassroom();
    const lines: string[] = [];
    // Drain le stream pour libérer le child.
    for await (const l of handle.stream()) lines.push(l);
    const r = await handle.wait();
    // exit !=0 attendu (script absent), mais wait() doit résoudre et
    // pouvoir être re-appelée (idempotence) — c'est l'invariant clé.
    const r2 = await handle.wait();
    assert.deepEqual(r, r2);
  });

  it("restartVllm() construit la commande sans throw côté stream", async () => {
    // Le script distant n'existe pas localement → exit !=0. On vérifie
    // surtout que ça ne plante pas et que le stream termine proprement.
    const runner = new PodRunner({ sshAlias: "ignored", sshBin: "bash" });
    const handle = runner.restartVllm({ adapterPath: "/tmp/dummy-adapter" });
    const lines: string[] = [];
    for await (const l of handle.stream()) lines.push(l);
    const { code, signal } = await handle.wait();
    // Soit code !=0 (script not found, exit 127), soit signal !=null
    // (selon comportement bash). On valide juste que la promise résout.
    assert.ok(code !== null || signal !== null);
  });
});

// Régression SIGKILL de secours (audit 2026-08-21).
//
// `cancel()` envoie SIGTERM puis, 5 s plus tard, un SIGKILL de secours. Ce
// second envoi était gardé par `if (!child.killed)` — or `child.killed` passe à
// true dès l'ENVOI du SIGTERM, jamais à la mort du processus. La branche était
// donc morte : un enfant qui ignore SIGTERM survivait indéfiniment.
//
// Le test passe par le vrai chemin (spawnSsh -> spawnAndWrap -> cancel) grâce à
// la couture `sshBin`, en lui donnant un faux ssh qui ignore SIGTERM.
describe("PodRunner — SIGKILL de secours", () => {
  it("tue un enfant qui ignore SIGTERM", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const dir = mkdtempSync(join(tmpdir(), "boby-sigkill-"));
    const fauxSsh = join(dir, "faux-ssh");
    // Un seul processus, sans enfant : SIGTERM ignoré, seul SIGKILL le termine.
    // Il annonce « PRET » une fois son handler posé — pas de sleep arbitraire,
    // sinon le test dépendrait de la charge de la machine.
    writeFileSync(
      fauxSsh,
      `#!${process.execPath}\n`
        + `process.on("SIGTERM", () => {});\n`
        + `process.stdout.write("PRET\\n");\n`
        + `setInterval(() => {}, 1000);\n`,
      { mode: 0o755 },
    );
    try {
      // killGraceMs court : la règle maison est « unitaires < 200 ms » (AGENTS.md).
      const runner = new PodRunner({ sshAlias: "ignored", sshBin: fauxSsh, killGraceMs: 60 });
      const handle = runner.trainSft();
      for await (const ligne of handle.stream()) {
        if (ligne.includes("PRET")) break;
      }
      handle.cancel();
      const issue = await Promise.race([
        handle.wait(),
        new Promise<{ signal: NodeJS.Signals | null }>((r) =>
          setTimeout(() => r({ signal: null }), 3_000),
        ),
      ]);
      if (issue.signal !== "SIGKILL" && handle.pid) {
        try { process.kill(handle.pid, "SIGKILL"); } catch { /* déjà mort */ }
      }
      assert.equal(
        issue.signal,
        "SIGKILL",
        "l'enfant a survécu au SIGTERM sans recevoir le SIGKILL de secours",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
