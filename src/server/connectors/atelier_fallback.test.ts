// Un serveur sans bac à sable ne coupe pas les discussions : la réponse continue sans outils, avec un avertissement.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AskRequest, ReplyChunk } from "./types.ts";

const root = mkdtempSync(join(tmpdir(), "boby-atelier-fallback-"));
const atelierPath = join(root, "atelier");
mkdirSync(atelierPath);
const fakeCli = join(root, "codex");
// Version trop ancienne : le contrôle du bac à sable échoue, l'exécution normale répond.
writeFileSync(fakeCli, `#!/bin/sh\nif [ "$1" = --version ]; then echo "codex-cli 0.1.0"; exit 0; fi\ncat >/dev/null\necho '${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "bonjour" } })}'\n`, { mode: 0o700 });
process.env.CODEX_CLI = fakeCli;
const { CodexCliConnector } = await import("./codex-cli.ts");
const { LINUX_SANDBOX_PROBES, linuxSocketPathFits } = await import("./atelier_native.ts");
after(() => rmSync(root, { recursive: true, force: true }));

test("atelier indisponible : Codex répond quand même, avec l'avertissement", async () => {
  const c = new CodexCliConnector();
  const handle = await c.sendMessage({ prompt: "salut", history: [], atelierPath } as AskRequest);
  let text = "";
  for await (const chunk of c.fetchReply(handle) as AsyncIterable<ReplyChunk>) text += chunk.delta ?? "";
  assert.match(text, /^⚠️ Atelier indisponible sur ce serveur/);
  assert.match(text, /bonjour$/);
});

test("atelier indisponible avec pièce jointe : Codex refuse plutôt que de sortir de l'atelier", async () => {
  const c = new CodexCliConnector();
  const handle = await c.sendMessage({ prompt: "lis la pièce", history: [], atelierPath, noTools: true } as AskRequest);
  await assert.rejects(async () => { for await (const _ of c.fetchReply(handle) as AsyncIterable<ReplyChunk>) { /* drainé */ } }, /Atelier indisponible sur ce serveur/);
});

test("bubblewrap est sondé par un vrai lancement qui monte /proc (pas --version)", () => {
  const bwrap: readonly string[] = LINUX_SANDBOX_PROBES.find(([cmd]) => cmd === "bwrap") ?? [];
  assert.ok(bwrap.includes("--proc") && !bwrap.includes("--version") && !bwrap.includes("-V"));
});

test("chemin d'atelier trop long pour les sockets Linux de Claude : refusé", () => {
  const id = "420bc352-7bb9-4fd0-bbb5-f6a86478953a";
  assert.equal(linuxSocketPathFits(`/var/lib/boby/atelier-root/ateliers/${id}`), false); // 111 octets, cas réel en prod
  assert.equal(linuxSocketPathFits(`/var/lib/boby/at/ateliers/${id}`), true);
});
