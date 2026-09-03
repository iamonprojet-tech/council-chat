import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { runCli, runCliStream } from "./process.ts";

const temp = mkdtempSync(join(tmpdir(), "boby-process-tree-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function parentWithDelayedDescendant(markerPath: string): string {
  const child = [
    "setTimeout(() => require('node:fs').writeFileSync(",
    JSON.stringify(markerPath),
    ", 'orphan'), 300)",
  ].join("");
  return [
    "const { spawn } = require('node:child_process');",
    `spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' });`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
}

test("runCliStream refuse une sortie partielle suivie d'un code non nul", async () => {
  const consume = async (): Promise<void> => {
    for await (const _chunk of runCliStream(
      process.execPath,
      ["-e", "process.stdout.write('BOBY_HEALTH_OK'); process.exit(1)"],
      { timeoutMs: 1_000 },
    )) {
      // La présence du témoin ne doit pas masquer le statut du processus.
    }
  };
  await assert.rejects(consume, /code 1/u);
});

test("runCliStream ne rate pas la fermeture d'un processus immédiat", { timeout: 5_000 }, async () => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const chunks: string[] = [];
    for await (const chunk of runCliStream(process.execPath, ["-e", "process.stdout.write('ok')"])) {
      chunks.push(chunk);
    }
    assert.equal(chunks.join(""), "ok");
  }
});

test("runCli tue aussi les descendants lors d'un abort externe", async () => {
  const marker = join(temp, "run-cli-orphan");
  const controller = new AbortController();
  const pending = runCli(process.execPath, ["-e", parentWithDelayedDescendant(marker)], {
    signal: controller.signal,
  });
  setTimeout(() => controller.abort("annulation test"), 50);
  await assert.rejects(pending);
  await wait(450);
  assert.equal(existsSync(marker), false);
});

test("runCliStream tue aussi les descendants lors d'un abort externe", async () => {
  const marker = join(temp, "run-cli-stream-orphan");
  const controller = new AbortController();
  const consume = async (): Promise<void> => {
    for await (const _chunk of runCliStream(
      process.execPath,
      ["-e", parentWithDelayedDescendant(marker)],
      { signal: controller.signal },
    )) {
      // Le parent ne produit rien : seul l'abort termine la lecture.
    }
  };
  const pending = consume();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending);
  await wait(450);
  assert.equal(existsSync(marker), false);
});

test("runCli traite un signal déjà annulé avant le lancement", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    runCli(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      signal: controller.signal,
      timeoutMs: 1_000,
    }),
  );
});

test("runCliStream couvre entrée stdin, fin normale et signal déjà annulé", async () => {
  const chunks: string[] = [];
  for await (const chunk of runCliStream(
    process.execPath,
    ["-e", "process.stdin.setEncoding('utf8'); let s=''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => process.stdout.write(s.toUpperCase()))"],
    { input: "boby", timeoutMs: 1_000 },
  )) chunks.push(chunk);
  assert.equal(chunks.join(""), "BOBY");

  const controller = new AbortController();
  controller.abort();
  const consume = async (): Promise<void> => {
    for await (const _chunk of runCliStream(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { signal: controller.signal, timeoutMs: 1_000 },
    )) { /* aucune sortie attendue */ }
  };
  await assert.rejects(consume);
});

test("runCliStream tue le groupe si le consommateur abandonne tôt", async () => {
  const marker = join(temp, "stream-consumer-return-orphan");
  const script = [
    "const { spawn } = require('node:child_process');",
    `spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'orphan'), 300)`) }], { stdio: 'ignore' });`,
    "process.stdout.write('premier');",
    "setInterval(() => {}, 1000);",
  ].join("\n");
  for await (const chunk of runCliStream(process.execPath, ["-e", script], { timeoutMs: 1_000 })) {
    assert.equal(chunk, "premier");
    break;
  }
  await wait(450);
  assert.equal(existsSync(marker), false);
});

test("runCliStream distingue binaire absent et timeout", async () => {
  const missing = async (): Promise<void> => {
    for await (const _chunk of runCliStream(
      join(temp, "missing-cli"),
      [],
      { timeoutMs: 200 },
    )) { /* aucune sortie */ }
  };
  await assert.rejects(missing, /introuvable/u);

  const timeout = async (): Promise<void> => {
    for await (const _chunk of runCliStream(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { timeoutMs: 20 },
    )) { /* aucune sortie */ }
  };
  await assert.rejects(timeout, /délai/iu);
});
