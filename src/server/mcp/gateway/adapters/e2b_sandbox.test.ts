// PR-PROJECTS v0.97 — Tests E2B sandbox adapter.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-e2b-test.sqlite";

import { Sandbox } from "e2b";
import { E2BSandboxAdapter } from "./e2b_sandbox.ts";
import { db } from "../../../db.ts";

// Ensure tools_registry table has at least the e2b_sandbox row for tests
beforeEach(() => {
  try {
    db.prepare(`
      INSERT OR IGNORE INTO tools_registry (tool_id, server_id, description, required_scopes, category, capabilities, tags, source, install_status, risk_level, requires_confirm, last_seen, created_at)
      VALUES ('sandbox.run_code', 'e2b_sandbox', 'desc', '[]', 'dev', '[]', '[]', 'builtin', 'pending', 'medium', 1, 'now', 'now')
      ON CONFLICT(tool_id) DO UPDATE SET install_status='pending'
    `).run();
  } catch (err) {
    // ignore
  }
});

const ORIG_KEY = process.env.E2B_API_KEY;
const originalCreate = Sandbox.create;

let mockFiles: Record<string, string> = {};
let mockCommandsRunCalledWith: string[] = [];
let mockClosed = false;
let mockSandboxOptions: any = null;
let mockCreateCount = 0;
let shouldFailCreate = false;

beforeEach(() => {
  delete process.env.E2B_API_KEY;
  mockFiles = {};
  mockCommandsRunCalledWith = [];
  mockClosed = false;
  mockSandboxOptions = null;
  mockCreateCount = 0;
  shouldFailCreate = false;

  // Stub Sandbox.create
  Sandbox.create = async (options: any) => {
    mockCreateCount++;
    mockSandboxOptions = options;
    if (shouldFailCreate) {
      throw new Error("sandbox creation failed");
    }
    return {
      sandboxId: "mock-sandbox-123",
      files: {
        write: async (path: string, content: string) => {
          mockFiles[path] = content;
        },
      },
      commands: {
        run: async (cmd: string, opts?: { timeout?: number }) => {
          mockCommandsRunCalledWith.push(cmd);
          if (cmd.includes("fail")) {
            return { stdout: "", stderr: "command failed", exitCode: 1 };
          }
          return { stdout: `output of ${cmd}`, stderr: "", exitCode: 0 };
        },
      },
      kill: async () => {
        mockClosed = true;
      },
    } as any;
  };
});

afterEach(() => {
  if (ORIG_KEY) process.env.E2B_API_KEY = ORIG_KEY;
  else delete process.env.E2B_API_KEY;
  Sandbox.create = originalCreate;
});

test("connect: fail when API key is missing", async () => {
  const a = new E2BSandboxAdapter();
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /E2B_API_KEY missing/);
  assert.equal(a.isConnected(), false);

  // Le registry reste fail-closed : connect() ne pilote jamais sa vérité.
  const row = db.prepare("SELECT install_status FROM tools_registry WHERE server_id = 'e2b_sandbox'").get() as { install_status: string } | undefined;
  assert.equal(row?.install_status, "pending");
});

test("connect: ok when API key is present", async () => {
  process.env.E2B_API_KEY = "test-key-xyz";
  const a = new E2BSandboxAdapter();
  const r = await a.connect();
  assert.equal(r.ok, true);
  assert.equal(a.isConnected(), true);

  const row = db.prepare("SELECT install_status FROM tools_registry WHERE server_id = 'e2b_sandbox'").get() as { install_status: string } | undefined;
  assert.equal(row?.install_status, "pending");
});

test("listTools: exposes sandbox.run_code", () => {
  const a = new E2BSandboxAdapter();
  const tools = a.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "sandbox.run_code");
});

test("call: rejects unknown tools", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();
  const r = await a.call("sandbox.other_tool", { code: "1" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /unknown tool/);
});

test("call: validates arguments", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();

  // Missing code
  let r = await a.call("sandbox.run_code", { language: "python" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /code.*required/);

  // Invalid language
  r = await a.call("sandbox.run_code", { code: "print(1)", language: "php" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /language must be/);

  // Invalid files format
  r = await a.call("sandbox.run_code", { code: "print(1)", language: "python", files: "not-an-object" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /files must be/);
});

test("call: runs Python code and cleans up", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();

  const r = await a.call("sandbox.run_code", {
    code: "print('hello')",
    language: "python",
    timeout_ms: 15000,
  });

  assert.equal(r.ok, true);
  assert.equal(mockCreateCount, 1);
  assert.equal(mockSandboxOptions.apiKey, "k");
  assert.equal(mockSandboxOptions.timeoutMs, 25000); // 15000 + 10000
  assert.equal(mockFiles["/tmp/main.py"], "print('hello')");
  assert.deepEqual(mockCommandsRunCalledWith, ["python3 /tmp/main.py"]);
  assert.equal(mockClosed, true);
  assert.equal((r.data as any).exit_code, 0);
  assert.match((r.data as any).stdout, /output of python3/);
});

test("call: runs Node code and cleans up", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();

  const r = await a.call("sandbox.run_code", {
    code: "console.log('hello')",
    language: "node",
  });

  assert.equal(r.ok, true);
  assert.equal(mockFiles["/tmp/main.js"], "console.log('hello')");
  assert.deepEqual(mockCommandsRunCalledWith, ["node /tmp/main.js"]);
  assert.equal(mockClosed, true);
});

test("call: runs Bash code and writes files", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();

  const r = await a.call("sandbox.run_code", {
    code: "echo hello",
    language: "bash",
    files: {
      "/tmp/input.txt": "some-data",
    },
  });

  assert.equal(r.ok, true);
  assert.equal(mockFiles["/tmp/input.txt"], "some-data");
  assert.equal(mockFiles["/tmp/run.sh"], "echo hello");
  assert.deepEqual(mockCommandsRunCalledWith, ["bash /tmp/run.sh"]);
  assert.equal(mockClosed, true);
});

test("call: enforces rate limiting (max 10 concurrent sandboxes)", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();

  const resolveCreations: any[] = [];
  Sandbox.create = () => new Promise<any>((resolve) => {
    resolveCreations.push(resolve);
  });

  const promises = [];
  for (let i = 0; i < 11; i++) {
    promises.push(a.call("sandbox.run_code", { code: "print(1)", language: "python" }));
  }

  // Clean up by resolving pending creates first
  for (const resolve of resolveCreations) {
    resolve({
      sandboxId: "mock-sandbox-123",
      files: { write: async () => {} },
      commands: { run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) },
      kill: async () => {},
    });
  }

  // Now all promises can resolve
  const results = await Promise.all(promises);
  const failed = results.filter(r => !r.ok);
  assert.equal(failed.length, 1);
  assert.match(failed[0]!.error ?? "", /rate limit exceeded/);
});

test("call: handles errors gracefully during execution", async () => {
  process.env.E2B_API_KEY = "k";
  const a = new E2BSandboxAdapter();
  await a.connect();

  shouldFailCreate = true;
  const r = await a.call("sandbox.run_code", { code: "print(1)", language: "python" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /Sandbox execution failed/);
  assert.equal((r.data as any).exit_code, -1);
});

test("call: exit_code != 0 → ok:false avec diagnostics (script échoué)", async () => {
  process.env.E2B_API_KEY = "k";
  // Sandbox qui s'exécute mais dont le script sort en code 1 (crash applicatif).
  Sandbox.create = (async () => ({
    sandboxId: "mock-fail-1",
    files: { write: async () => {} },
    commands: { run: async () => ({ stdout: "partial output", stderr: "boom", exitCode: 1 }) },
    kill: async () => {},
  })) as any;
  const a = new E2BSandboxAdapter();
  await a.connect();
  const r = await a.call("sandbox.run_code", { code: "import sys; sys.exit(1)", language: "python" });
  // Avant le fix : ok:true (le workflow croyait au succès). Désormais ok:false.
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /exited with code 1/);
  assert.equal((r.data as any).exit_code, 1);
  assert.match((r.data as any).stderr, /boom/);
  assert.match((r.data as any).stdout, /partial output/);
});
