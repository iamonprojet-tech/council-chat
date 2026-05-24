// PR-MEM-V2 — Tests unitaires : chunker, indexer (blocklist + heuristic secret),
// retrieval (FTS5 BM25 + recency + CDC boost), injection (toggle on/off, budget).
//
// Utilise BOBY_DB_PATH = ./tmp pour isoler la DB de test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "mem-v2-"));
process.env.BOBY_DB_PATH = join(tmp, "test.sqlite");
process.env.BOBY_MEMORY_V2_ROOT = tmp;
process.env.BOBY_MEMORY_V2_CRON = "0";
process.env.BOBY_MEMORY_V2_BOOT_INDEX = "0";

// Note: les modules `schema.ts`, `indexer.ts`, etc. lisent BOBY_DB_PATH AU MOMENT
// du require. Donc l'env doit être posé AVANT l'import. Les imports ci-dessous
// sont dynamiques pour cette raison.
const schema = await import("./schema.ts");
const chunker = await import("./chunker.ts");
const retrieval = await import("./retrieval.ts");
const indexer = await import("./indexer.ts");
const inject = await import("./inject.ts");
const settings = await import("./settings.ts");

test("chunker.markdown — split par heading, titre détecté", () => {
  const text = [
    "# Top",
    "intro paragraph",
    "",
    "## Section A",
    "body A1 line",
    "body A2 line",
    "",
    "## Section B",
    "body B",
  ].join("\n");
  const chunks = chunker.chunkMarkdown(text);
  assert.ok(chunks.length >= 2, "au moins 2 sections");
  const titles = chunks.map((c) => c.title);
  assert.ok(titles.some((t) => t.startsWith("Section A")) || titles.some((t) => t.startsWith("Top")));
});

test("chunker.code — split sur fonction/class", () => {
  const text = [
    "export function foo() { return 1; }",
    "",
    "export class Bar { a = 1; b = 2; }",
    "",
    "export interface Baz { x: number; }",
  ].join("\n");
  const chunks = chunker.chunkCode(text);
  assert.ok(chunks.length >= 1, "au moins 1 chunk code");
});

test("chunker.commit — content contient hash + subject", () => {
  const c = chunker.chunkCommit({
    hash: "abc1234567890",
    author: "Bibi",
    date: "2026-05-24T10:00:00Z",
    subject: "feat: do the thing",
    body: "Détails du commit.",
  });
  assert.match(c.content, /abc1234567890/);
  assert.match(c.content, /feat: do the thing/);
});

test("chunker.message — skip si < 200 chars", () => {
  const c1 = chunker.chunkMessage({
    conv_id: "c", msg_id: "m", author: "Bibi", content: "short",
  });
  assert.equal(c1, null);
  const c2 = chunker.chunkMessage({
    conv_id: "c", msg_id: "m", author: "Bibi", content: "a".repeat(250),
  });
  assert.ok(c2);
  assert.match(c2!.title, /^Bibi:/);
});

test("indexer.isBlocked — .env, .ssh, secrets, node_modules", () => {
  assert.equal(indexer.isBlocked(".env"), true);
  assert.equal(indexer.isBlocked(".env.production"), true);
  assert.equal(indexer.isBlocked(".ssh/id_rsa"), true);
  assert.equal(indexer.isBlocked("secrets/creds.json"), true);
  assert.equal(indexer.isBlocked("foo/credentials.json"), true);
  assert.equal(indexer.isBlocked("node_modules/foo/index.js"), true);
  assert.equal(indexer.isBlocked(".git/objects/abc"), true);
  assert.equal(indexer.isBlocked("private_key.pem"), true);
  assert.equal(indexer.isBlocked("data/council.sqlite"), true);
  assert.equal(indexer.isBlocked("src/server/app.ts"), false);
  assert.equal(indexer.isBlocked("docs/README.md"), false);
});

test("indexer.containsSecretHeuristic — détecte AWS, OpenAI, Slack, GitHub", () => {
  assert.equal(indexer.containsSecretHeuristic("AKIAIOSFODNN7EXAMPLE"), true);
  assert.equal(indexer.containsSecretHeuristic("sk-abc123def456ghi789jkl0"), true);
  assert.equal(indexer.containsSecretHeuristic("xoxb-1234-abcd-efghijklmnop"), true);
  assert.equal(indexer.containsSecretHeuristic('password: "S3cr3tP4ssw0rd"'), true);
  assert.equal(indexer.containsSecretHeuristic("normal code = const a = 1"), false);
});

test("indexer.runFullIndex — indexe code+docs+cdc+git d'un mini-repo", async () => {
  // Setup mini-repo dans tmp
  mkdirSync(join(tmp, "src"), { recursive: true });
  mkdirSync(join(tmp, "docs"), { recursive: true });
  writeFileSync(join(tmp, "src", "foo.ts"), [
    "// foo.ts",
    "export function helloWorld(): string {",
    "  return 'hello PR-MEM-V2';",
    "}",
  ].join("\n"));
  writeFileSync(join(tmp, "docs", "ARCHITECTURE.md"), [
    "# Architecture",
    "## Memory V2",
    "Description du système mémoire massif.",
  ].join("\n"));
  writeFileSync(join(tmp, "docs", "CDC_BOBY.md"), [
    "# CDC boby",
    "Source unique de vérité boby.",
  ].join("\n"));

  schema.purgeAllChunks();
  const stats = await indexer.runFullIndex();
  assert.ok(stats.indexed >= 2, `indexed at least 2 (got ${stats.indexed})`);
  assert.ok((stats.by_source.cdc ?? 0) >= 1, "CDC indexé séparément");
  assert.equal(stats.skipped_secret, 0);
});

test("indexer — skip fichier blocklisté (.env)", async () => {
  writeFileSync(join(tmp, ".env"), "OPENAI_API_KEY=sk-abcdefghijklmnop1234567890");
  schema.purgeAllChunks();
  const stats = await indexer.runFullIndex();
  // Aucun chunk ne doit référencer .env
  const chunks = schema.listChunks(200, 0);
  assert.equal(chunks.some((c) => c.source_path.includes(".env")), false);
  // skipped_blocked > 0 OR le fichier n'a juste pas été scanné (walk skip)
  assert.ok(stats.indexed > 0, "autres fichiers indexés normalement");
});

test("retrieval.searchV2 — trouve chunk par mot-clé via FTS5 BM25", async () => {
  // re-indexe les fichiers déjà créés
  schema.purgeAllChunks();
  await indexer.runFullIndex();
  const results = retrieval.searchV2("helloWorld", { k: 5 });
  assert.ok(results.length >= 1, `attendu >=1 résultat (got ${results.length})`);
  // chunk pertinent doit avoir helloWorld dans le contenu
  assert.ok(results.some((r) => r.content.includes("helloWorld")), "match contenu");
});

test("retrieval.searchV2 — CDC chunks ont priority_boost > 0", async () => {
  schema.purgeAllChunks();
  await indexer.runFullIndex();
  const cdcs = schema.listChunksBySource("cdc", 50, 0);
  assert.ok(cdcs.length >= 1, "au moins 1 chunk CDC");
  assert.ok(cdcs.every((c) => c.priority_boost > 0), "tous les CDC chunks boostés");
});

test("inject.buildV2Context — toggle OFF → text vide", async () => {
  schema.purgeAllChunks();
  await indexer.runFullIndex();
  settings.setMemoryV2Toggle(false);
  const pack = inject.buildV2Context({ query: "anything" });
  assert.equal(pack.enabled, false);
  assert.equal(pack.text, "");
  settings.setMemoryV2Toggle(true);
});

test("inject.buildV2Context — CDC chunks injectés en priorité", async () => {
  schema.purgeAllChunks();
  await indexer.runFullIndex();
  settings.setMemoryV2Toggle(true);
  const pack = inject.buildV2Context({ query: "boby" });
  assert.ok(pack.text.length > 0, "text non vide");
  // CDC en premier
  if (pack.chunks.length > 1) {
    const cdcIdx = pack.chunks.findIndex((c) => c.source === "cdc");
    if (cdcIdx >= 0) {
      assert.equal(cdcIdx, 0, "CDC en premier");
    }
  }
  assert.match(pack.text, /<project_memory/);
});

test("inject.withMemoryV2Prefix — préfixe le system prompt", async () => {
  schema.purgeAllChunks();
  await indexer.runFullIndex();
  settings.setMemoryV2Toggle(true);
  const out = inject.withMemoryV2Prefix("you are boby", "memory architecture");
  assert.ok(out.length >= "you are boby".length);
  assert.ok(out.endsWith("you are boby"), "system prompt suffix");
});

test("inject — budget cap respecté", () => {
  // On force k=1 + budget tiny, doit tronquer
  const pack = inject.buildV2Context({ query: "boby", k: 30, budgetChars: 1500 });
  assert.ok(pack.text.length <= 1600, `cap budget respecté (${pack.text.length})`);
});

test("settings — toggle persist + cache", () => {
  settings.setMemoryV2Toggle(false);
  assert.equal(settings.getMemoryV2Toggle(), false);
  settings.setMemoryV2Toggle(true);
  assert.equal(settings.getMemoryV2Toggle(), true);
});

// Cleanup au unload
process.on("exit", () => {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});
