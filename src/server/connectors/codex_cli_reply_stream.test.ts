// Flux de réponse du connecteur Codex CLI exercé contre un VRAI binaire
// factice : le connecteur lance un process, lit son JSONL et rend un unique
// chunk. Le scénario est piloté par un fichier lu à CHAQUE exécution du faux
// CLI, si bien que le module n'est importé qu'une fois (`CODEX_CLI` est figé
// au chargement). Aucun fournisseur, aucun réseau.

import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import type { AskRequest, Connector, ReplyChunk } from "./types.ts";
import { advanceCodexAuthEpoch } from "./codex_auth_epoch.ts";

const root = mkdtempSync(join(tmpdir(), "boby-codex-cli-"));
const scenarioPath = join(root, "scenario.txt");
const exitCodePath = join(root, "exit-code.txt");
const fakeCli = join(root, "codex");
const contextPath = join(root, "cwd");
mkdirSync(contextPath, { recursive: true });
writeFileSync(scenarioPath, "");
writeFileSync(exitCodePath, "0\n");
writeFileSync(
  fakeCli,
  `#!/bin/sh\ncat >/dev/null\ncat ${scenarioPath}\nexit "$(cat ${exitCodePath})"\n`,
  { mode: 0o700 },
);
chmodSync(fakeCli, 0o700);
process.env.CODEX_CLI = fakeCli;

const { CodexCliConnector } = await import("./codex-cli.ts");
const connector: Connector = new CodexCliConnector();

function scenario(stdout: string, exitCode: number): void {
  writeFileSync(scenarioPath, stdout);
  writeFileSync(exitCodePath, `${exitCode}\n`);
}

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

describe("Codex CLI — flux de réponse contre un binaire réel", () => {
  it("rend un unique chunk (réponse + raisonnement) puis s'épuise", async () => {
    scenario(
      [
        JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "réflexion" } }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "bonjour" } }),
      ].join("\n") + "\n",
      0,
    );
    const stream = connector.fetchReply(await connector.sendMessage(ask()));
    assert.deepEqual(await collect(stream), [{ delta: "bonjour", thinking: "réflexion" }]);
    // Le flux est épuisé : un second parcours ne relance pas le CLI.
    assert.deepEqual(await collect(stream), []);
  });

  it("rend le chunk sans `thinking` quand le CLI n'émet aucun raisonnement", async () => {
    scenario(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "sec" } }) + "\n",
      0,
    );
    assert.deepEqual(
      await collect(connector.fetchReply(await connector.sendMessage(ask()))),
      [{ delta: "sec", thinking: undefined }],
    );
  });

  it("refuse un code de sortie non nul sans inventer de réponse", async () => {
    scenario("", 3);
    const handle = await connector.sendMessage(ask());
    await assert.rejects(() => collect(connector.fetchReply(handle)), /code 3/);
  });

  it("refuse une sortie vide au lieu de rendre un message creux", async () => {
    scenario("   \n", 0);
    const handle = await connector.sendMessage(ask());
    await assert.rejects(() => collect(connector.fetchReply(handle)), /aucune réponse exploitable/);
  });

  it("refuse d'attribuer une réponse commencée avant une nouvelle connexion", async () => {
    scenario("ancienne réponse\n", 0);
    const result = collect(connector.fetchReply(await connector.sendMessage(ask())));
    advanceCodexAuthEpoch();
    await assert.rejects(result, /État d’authentification Codex modifié pendant la réponse/);
  });

  it("déclare le CLI disponible quand le statut de connexion réussit", async () => {
    scenario("Logged in with ChatGPT\n", 0);
    assert.deepEqual(await connector.healthCheck(), {
      ok: true,
      available: true,
      authenticated: true,
      inference_tested: false,
      failed: false,
      detail: `CLI \`${fakeCli}\` authentifié (participant en sandbox read-only).`,
    });
  });
});
