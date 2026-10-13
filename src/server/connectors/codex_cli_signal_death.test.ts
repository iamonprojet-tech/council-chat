// Mort du CLI Codex PAR SIGNAL — le cas que `codex_cli_reply_stream.test.ts`
// ne peut pas atteindre : il pilote toujours un code de sortie ENTIER, si bien
// que `r.code ?? "inconnu"` n'évalue jamais son opérande droit.
//
// `runCli` (process.ts) résout `{ code }` depuis `child.on("close", (code) …)` :
// Node passe `code = null` quand le process a été terminé par un signal. Le
// message produit doit alors dire « code inconnu » — et surtout ne JAMAIS
// inventer une réponse d'assistant à partir d'une sortie tronquée.
//
// Comme chez le voisin, le scénario est piloté par un FICHIER relu à chaque
// exécution du faux binaire : le module n'est donc importé qu'une seule fois
// (`CODEX_CLI` est figé au chargement). Aucun réseau, aucun fournisseur.

import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import type { AskRequest, Connector, ReplyChunk } from "./types.ts";

const root = mkdtempSync(join(tmpdir(), "boby-codex-signal-"));
const contextPath = join(root, "cwd");
mkdirSync(contextPath, { recursive: true });
const deathPath = join(root, "death.txt");
writeFileSync(deathPath, "signal\n");

// Faux CLI réel : draine son stdin (le connecteur y écrit le prompt), puis
// meurt soit par SIGKILL, soit par code de sortie entier.
const fakeCli = join(root, "codex");
writeFileSync(
  fakeCli,
  `#!/bin/sh\ncat >/dev/null\nif [ "$(cat ${deathPath})" = signal ]; then kill -9 $$; fi\nexit 3\n`,
  { mode: 0o700 },
);
chmodSync(fakeCli, 0o700);

// `CLI` est figé au CHARGEMENT du module : l'env doit être posé avant l'import.
process.env.CODEX_CLI = fakeCli;
const { CodexCliConnector, extractCodexFailure } = await import("./codex-cli.ts");
const connector: Connector = new CodexCliConnector();

function ask(): AskRequest {
  return { prompt: "salut", history: [], contextPath } as AskRequest;
}

async function collect(iterable: AsyncIterable<ReplyChunk>): Promise<ReplyChunk[]> {
  const chunks: ReplyChunk[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

after(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("Codex CLI — le CLI meurt par signal", () => {
  it("rend « code inconnu » sans inventer de réponse quand le CLI est tué", async () => {
    // Prérequis du scénario : sans événement `turn.failed` ni marqueur d'auth,
    // `failure` est nullish → c'est le TEMPLATE qui est levé, pas un message
    // produit. C'est la première des deux règles court-circuit de la ligne.
    assert.equal(extractCodexFailure("", ""), null);

    writeFileSync(deathPath, "signal\n");
    const handle = await connector.sendMessage(ask());
    const chunks: ReplyChunk[] = [];
    let caught: unknown;
    try {
      for await (const chunk of connector.fetchReply(handle)) chunks.push(chunk);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, "le flux doit rejeter");
    // Libellé DISCRIMINANT : « inconnu » ne peut être produit que si `r.code`
    // était nullish, c'est-à-dire une mort par signal (et non un code entier).
    assert.equal((caught as Error).message, "Codex n'a pas pu répondre (code inconnu).");
    // Aucun chunk n'a fuité : la sortie tronquée d'un process tué ne doit
    // jamais devenir une réponse d'assistant.
    assert.deepEqual(chunks, []);
  });

  it("contre-épreuve : un code de sortie entier reste rapporté tel quel", async () => {
    // Prouve que le cas précédent vient bien d'un `code` nullish, et non d'une
    // lecture cassée de `r.code` qui rendrait « inconnu » pour tout le monde.
    writeFileSync(deathPath, "exit\n");
    const handle = await connector.sendMessage(ask());
    await assert.rejects(
      () => collect(connector.fetchReply(handle)),
      /^Error: Codex n'a pas pu répondre \(code 3\)\.$/,
    );
  });
});
