// Une CLI qui se ferme sans lire une longue demande ne doit jamais arrêter le serveur (EPIPE non géré).
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCli, runCliStream } from "./process.ts";

const big = "é".repeat(300_000); // bien au-delà du tampon du tube
const quitte = ["-e", "process.exit(1)"];

test("runCli : la CLI part sans lire sa demande, l'échec est un code de sortie", async () => {
  const r = await runCli(process.execPath, quitte, { input: big });
  assert.equal(r.code, 1);
});

test("runCliStream : la CLI part sans lire sa demande, l'échec est une erreur ordinaire", async () => {
  await assert.rejects(async () => { for await (const _ of runCliStream(process.execPath, quitte, { input: big })) { /* rien */ } }, /code 1/);
  await new Promise((r) => setTimeout(r, 200)); // laisse passer un EPIPE tardif
});
