// Tests E2B adapter v2 (SDK officiel e2b). Pattern factory injectable, pas
// de monkeypatch global. Live test gated derrière BOBY_E2B_LIVE=1.
//
// V1 (mock fetch HTTP) abandonnée parce que l'API REST `/processes` n'existe
// pas dans E2B réel — exec passe par WebSocket envd via le SDK.

import { test } from "node:test";
import assert from "node:assert/strict";
import { E2BAdapter, type SandboxFactory, type SandboxHandle } from "./e2b.ts";

const LIVE = !!process.env.BOBY_E2B_LIVE;
const ORIGINAL_KEY = process.env.E2B_API_KEY;

interface MockRun {
  cmd: string;
  timeoutMs?: number;
}

function buildFactory(opts: {
  sandboxId?: string;
  runImpl?: (cmd: string, opts?: { timeoutMs?: number }) => Promise<{ stdout?: string; stderr?: string; exitCode?: number }>;
  killImpl?: () => Promise<void>;
  createImpl?: () => Promise<void>;
}): { factory: SandboxFactory; runs: MockRun[]; kills: number; creates: number } {
  const runs: MockRun[] = [];
  let kills = 0;
  let creates = 0;
  const factory: SandboxFactory = {
    create: async () => {
      creates++;
      if (opts.createImpl) await opts.createImpl();
      const handle: SandboxHandle = {
        sandboxId: opts.sandboxId ?? "sbx-mock-1",
        commands: {
          run: async (cmd, runOpts) => {
            runs.push({ cmd, timeoutMs: runOpts?.timeoutMs });
            if (opts.runImpl) return opts.runImpl(cmd, runOpts);
            return { stdout: "default-stdout", stderr: "", exitCode: 0 };
          },
        },
        kill: async () => {
          kills++;
          if (opts.killImpl) await opts.killImpl();
        },
      };
      return handle;
    },
  };
  return { factory, runs, kills: { valueOf: () => kills } as unknown as number, creates: { valueOf: () => creates } as unknown as number };
}

// Counter wrapper — number primitives don't capture mutation. Use objects.
function buildFactoryV2(opts: {
  sandboxId?: string;
  runImpl?: (cmd: string, opts?: { timeoutMs?: number }) => Promise<{ stdout?: string; stderr?: string; exitCode?: number }>;
  killImpl?: () => Promise<void>;
  createImpl?: () => Promise<void>;
}): { factory: SandboxFactory; runs: MockRun[]; stats: { kills: number; creates: number } } {
  const runs: MockRun[] = [];
  const stats = { kills: 0, creates: 0 };
  const factory: SandboxFactory = {
    create: async () => {
      stats.creates++;
      if (opts.createImpl) await opts.createImpl();
      const handle: SandboxHandle = {
        sandboxId: opts.sandboxId ?? "sbx-mock-1",
        commands: {
          run: async (cmd, runOpts) => {
            runs.push({ cmd, timeoutMs: runOpts?.timeoutMs });
            if (opts.runImpl) return opts.runImpl(cmd, runOpts);
            return { stdout: "default-stdout", stderr: "", exitCode: 0 };
          },
        },
        kill: async () => {
          stats.kills++;
          if (opts.killImpl) await opts.killImpl();
        },
      };
      return handle;
    },
  };
  return { factory, runs, stats };
}

// --- Unit tests (no live) --------------------------------------------------

test("e2b: connect refuse si E2B_API_KEY absent", async () => {
  delete process.env.E2B_API_KEY;
  const { factory } = buildFactoryV2({});
  const a = new E2BAdapter({ factory });
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /E2B_API_KEY missing/);
  assert.equal(a.isConnected(), false);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
});

test("e2b: listTools retourne 3 variants (python/node/bash)", () => {
  const { factory } = buildFactoryV2({});
  const a = new E2BAdapter({ factory });
  const tools = a.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["sandbox.bash", "sandbox.node", "sandbox.python"]);
  for (const t of tools) {
    assert.deepEqual(t.requiredScopes, ["sandbox:exec"]);
  }
});

test("e2b: isConnected false avant connect", () => {
  const { factory } = buildFactoryV2({});
  const a = new E2BAdapter({ factory });
  assert.equal(a.isConnected(), false);
});

test("e2b: call avant connect retourne error explicite", async () => {
  delete process.env.E2B_API_KEY;
  const { factory } = buildFactoryV2({});
  const a = new E2BAdapter({ factory });
  const r = await a.call("sandbox.python", { code: "print('hi')" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("e2b: call rejette tool inconnu", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory } = buildFactoryV2({});
  const a = new E2BAdapter({ factory });
  await a.connect();
  const r1 = await a.call("filesystem.read", { code: "x" });
  assert.equal(r1.ok, false);
  assert.match(r1.error ?? "", /unknown tool/);
  const r2 = await a.call("sandbox.ruby", { code: "x" });
  assert.equal(r2.ok, false);
  assert.match(r2.error ?? "", /unknown E2B variant/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: call rejette args sans code", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory } = buildFactoryV2({});
  const a = new E2BAdapter({ factory });
  await a.connect();
  const r1 = await a.call("sandbox.python", {});
  assert.equal(r1.ok, false);
  assert.match(r1.error ?? "", /code.*required/);
  const r2 = await a.call("sandbox.python", { code: 42 as unknown as string });
  assert.equal(r2.ok, false);
  assert.match(r2.error ?? "", /code.*required/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: call complet — create → run → kill + retour stdout/exit_code", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory, runs, stats } = buildFactoryV2({
    sandboxId: "sbx-abc123",
    runImpl: async () => ({ stdout: "hello\n", stderr: "", exitCode: 0 }),
  });
  const a = new E2BAdapter({ factory });
  await a.connect();
  const r = await a.call("sandbox.python", { code: "print('hello')" });
  assert.equal(r.ok, true, `expected ok=true, got: ${JSON.stringify(r)}`);
  assert.equal((r.data as { stdout: string }).stdout, "hello\n");
  assert.equal((r.data as { exit_code: number }).exit_code, 0);
  assert.equal((r.data as { sandbox_id: string }).sandbox_id, "sbx-abc123");
  assert.equal(stats.creates, 1);
  assert.equal(stats.kills, 1);
  assert.equal(runs.length, 1);
  // La commande exécutée wrappe le code en base64+stdin pipe vers python3
  assert.match(runs[0]!.cmd, /python3$/);
  assert.match(runs[0]!.cmd, /base64 -d \| python3$/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: cleanup kill() exécuté même si commands.run throw", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory, stats } = buildFactoryV2({
    sandboxId: "sbx-fail42",
    runImpl: async () => { throw new Error("exec crashed"); },
  });
  const a = new E2BAdapter({ factory });
  await a.connect();
  const r = await a.call("sandbox.bash", { code: "exit 1" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /E2B exec exception.*exec crashed/);
  assert.equal(stats.kills, 1, "kill() must run in finally even on exec exception");
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: erreur explicite si Sandbox.create throw", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory } = buildFactoryV2({
    createImpl: async () => { throw new Error("API auth failed"); },
  });
  const a = new E2BAdapter({ factory });
  await a.connect();
  const r = await a.call("sandbox.python", { code: "x = 1" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /E2B create exception.*API auth failed/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: wrapCommand cmd diffère selon variant (python/node/bash)", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory, runs } = buildFactoryV2({
    runImpl: async () => ({ stdout: "ok", exitCode: 0 }),
  });
  const a = new E2BAdapter({ factory });
  await a.connect();
  await a.call("sandbox.python", { code: "p" });
  await a.call("sandbox.node", { code: "n" });
  await a.call("sandbox.bash", { code: "b" });
  assert.equal(runs.length, 3);
  assert.match(runs[0]!.cmd, /\| python3$/);
  assert.match(runs[1]!.cmd, /\| node$/);
  assert.match(runs[2]!.cmd, /\| bash$/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: timeout_s passé à commands.run en ms", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const { factory, runs } = buildFactoryV2({
    runImpl: async () => ({ stdout: "ok", exitCode: 0 }),
  });
  const a = new E2BAdapter({ factory });
  await a.connect();
  await a.call("sandbox.python", { code: "x", timeout_s: 60 });
  assert.equal(runs[0]!.timeoutMs, 60_000);
  // Clamping > 300 → 300
  await a.call("sandbox.python", { code: "x", timeout_s: 9999 });
  assert.equal(runs[1]!.timeoutMs, 300_000);
  // Invalide → default 30
  await a.call("sandbox.python", { code: "x", timeout_s: -5 });
  assert.equal(runs[2]!.timeoutMs, 30_000);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

// --- Live test (gated) -----------------------------------------------------

test("e2b live: real execution (requires BOBY_E2B_LIVE=1 + E2B_API_KEY)", { skip: !LIVE }, async () => {
  const a = new E2BAdapter();
  const c = await a.connect();
  assert.equal(c.ok, true, `connect failed: ${c.error}`);
  const r = await a.call("sandbox.python", { code: "print(2 + 2)" });
  assert.equal(r.ok, true, `call failed: ${r.error}`);
  const data = r.data as { stdout: string; exit_code: number; sandbox_id: string };
  assert.match(data.stdout, /4/);
  assert.equal(data.exit_code, 0);
  assert.ok(data.sandbox_id, "sandbox_id should be present");
});
