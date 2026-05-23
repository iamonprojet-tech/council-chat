// PR75 — Tests filesystem adapter.
//
// Mix unit (logique pure, sans spawn) + integration (vrai subprocess MCP).
// Les tests integration sont skipés si SKIP_FS_INTEGRATION=1 (utile en CI
// quand npx ne peut pas joindre le registry).
//
// Run : node --test --experimental-strip-types src/server/mcp/gateway/adapters/filesystem.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilesystemAdapter } from "./filesystem.ts";

const SKIP_INTEGRATION = process.env.SKIP_FS_INTEGRATION === "1";

// --- Unit tests : logique pure -------------------------------------------

test("filesystem: listTools() avant connect retourne le defaultHint", () => {
  const a = new FilesystemAdapter();
  const tools = a.listTools();
  assert.ok(tools.length >= 4);
  // read tools doivent requérir fs:read seulement
  const readFile = tools.find((t) => t.name === "filesystem.read_text_file");
  assert.ok(readFile, "read_text_file présent");
  assert.deepEqual(readFile.requiredScopes, ["fs:read"]);
  // write tools doivent requérir fs:write
  const writeFile = tools.find((t) => t.name === "filesystem.write_file");
  assert.ok(writeFile, "write_file présent");
  assert.ok(writeFile.requiredScopes.includes("fs:write"));
});

test("filesystem: isConnected() est false avant connect", () => {
  const a = new FilesystemAdapter();
  assert.equal(a.isConnected(), false);
});

test("filesystem: call() avant connect retourne error explicite (pas de fallback)", async () => {
  const a = new FilesystemAdapter();
  const r = await a.call("filesystem.read_text_file", { path: "/tmp/x" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("filesystem: dispose() idempotent", async () => {
  const a = new FilesystemAdapter();
  // Ne devrait pas throw même sans subprocess.
  await a.dispose();
  await a.dispose();
  assert.equal(a.isConnected(), false);
});

// --- Integration tests : vrai subprocess MCP -----------------------------

test("filesystem [integration]: connect → initialize → tools/list", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const root = join(tmpdir(), `boby-fs-test-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  process.env.BOBY_FS_MCP_ROOTS = root;

  const a = new FilesystemAdapter();
  const conn = await a.connect();
  assert.equal(conn.ok, true, `connect ok (err: ${conn.error})`);
  assert.equal(a.isConnected(), true);

  const tools = a.listTools();
  // Le vrai server expose 14+ tools (read_text_file, write_file, etc).
  assert.ok(tools.length >= 10, `tools.length=${tools.length}`);
  // Vérifier la présence d'un tool read et write.
  assert.ok(tools.some((t) => t.name === "filesystem.read_text_file"));
  assert.ok(tools.some((t) => t.name === "filesystem.write_file"));
  // Scope mapping correct.
  const writeTool = tools.find((t) => t.name === "filesystem.write_file")!;
  assert.ok(writeTool.requiredScopes.includes("fs:write"));

  await a.dispose();
  rmSync(root, { recursive: true, force: true });
});

test("filesystem [integration]: list_directory + write_file + read_text_file flow", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const root = join(tmpdir(), `boby-fs-test-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  process.env.BOBY_FS_MCP_ROOTS = root;

  const a = new FilesystemAdapter();
  const conn = await a.connect();
  assert.equal(conn.ok, true);

  // 1. list_directory (vide initialement)
  const list1 = await a.call("filesystem.list_directory", { path: root });
  assert.equal(list1.ok, true, `list_directory: ${list1.error}`);

  // 2. write_file
  const target = join(root, "hello.txt");
  const write = await a.call("filesystem.write_file", { path: target, content: "hello PR75" });
  assert.equal(write.ok, true, `write_file: ${write.error}`);

  // 3. read_text_file
  const read = await a.call("filesystem.read_text_file", { path: target });
  assert.equal(read.ok, true, `read_text_file: ${read.error}`);
  const content = JSON.stringify(read.data);
  assert.match(content, /hello PR75/);

  await a.dispose();
  rmSync(root, { recursive: true, force: true });
});

test("filesystem [integration]: tools/call sur path hors root → error retournée par le serveur (pas crash)", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const root = join(tmpdir(), `boby-fs-test-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  process.env.BOBY_FS_MCP_ROOTS = root;

  const a = new FilesystemAdapter();
  await a.connect();

  // Tentative de lecture hors root — le server MCP doit refuser
  const r = await a.call("filesystem.read_text_file", { path: "/etc/passwd" });
  assert.equal(r.ok, false, "doit retourner erreur");
  // Le message exact dépend du serveur, on vérifie juste qu'il est non vide
  assert.ok(r.error && r.error.length > 0);

  await a.dispose();
  rmSync(root, { recursive: true, force: true });
});

test("filesystem [integration]: cleanup subprocess après dispose (pas zombie)", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const root = join(tmpdir(), `boby-fs-test-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  process.env.BOBY_FS_MCP_ROOTS = root;

  const a = new FilesystemAdapter();
  await a.connect();
  assert.equal(a.isConnected(), true);
  await a.dispose();
  assert.equal(a.isConnected(), false);

  // Un call après dispose doit échouer explicitement (pas crash, pas hang).
  const r = await a.call("filesystem.read_text_file", { path: join(root, "x") });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);

  rmSync(root, { recursive: true, force: true });
});

// --- Safety patterns coverage tests (PR75 additions) ---------------------

test("safety: pattern ~/.ssh/ bloque les accès aux clés SSH", async () => {
  const { safetyVerdict } = await import("../safety.ts");
  const d = safetyVerdict(
    {
      server: "filesystem",
      tool: "filesystem.read_text_file",
      args: { path: "/home/user/.ssh/id_rsa" },
      conversationId: "c1",
    },
    { serverEnabledForConv: true, grantedScopes: ["fs:read"], requiredScopes: ["fs:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /ssh/);
});

test("safety: pattern .env bloque les dotenv", async () => {
  const { safetyVerdict } = await import("../safety.ts");
  const d = safetyVerdict(
    {
      server: "filesystem",
      tool: "filesystem.read_text_file",
      args: { path: "/var/lib/app/.env" },
      conversationId: "c1",
    },
    { serverEnabledForConv: true, grantedScopes: ["fs:read"], requiredScopes: ["fs:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /dotenv/);
});

test("safety: pattern id_rsa bloque les clés privées", async () => {
  const { safetyVerdict } = await import("../safety.ts");
  const d = safetyVerdict(
    {
      server: "filesystem",
      tool: "filesystem.read_text_file",
      args: { path: "/tmp/id_rsa" },
      conversationId: "c1",
    },
    { serverEnabledForConv: true, grantedScopes: ["fs:read"], requiredScopes: ["fs:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /private key|ssh/);
});
