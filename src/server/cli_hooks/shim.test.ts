// Spec 008 — le shim est le seul code qui tourne DANS le processus `claude`.
// On l'exécute pour de vrai (c'est un script Node autonome) contre un FAUX
// socket tenu par le test ; aucun CLI réel n'est lancé.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { SHIM_FILENAME, writeShim } from "./shim.ts";

const ROOT = mkdtempSync(join(tmpdir(), "boby-shim-"));
const SOCK = join(ROOT, "b.sock");
const shimPath = writeShim(ROOT);

interface FakeBridge {
  frames: string[];
  server: Server;
  respond: ((frame: string, socket: Socket) => void) | null;
}
const bridge: FakeBridge = { frames: [], server: createServer(), respond: null };

before(async () => {
  bridge.server.on("connection", (socket) => {
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("error", () => { /* client parti */ });
    socket.on("data", (d: string) => {
      buf += d;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const frame = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      bridge.frames.push(frame);
      bridge.respond?.(frame, socket);
    });
  });
  await new Promise<void>((resolve) => bridge.server.listen(SOCK, resolve));
});

after(async () => {
  await new Promise<void>((resolve) => bridge.server.close(() => resolve()));
  rmSync(ROOT, { recursive: true, force: true });
});

interface ShimRun { stdout: string; stderr: string; status: number | null; ms: number }

function runShim(
  payload: unknown,
  opts: { args?: string[]; env?: Record<string, string>; sock?: string } = {},
): Promise<ShimRun> {
  // spawn ASYNCHRONE : le faux pont vit dans ce processus ; un spawnSync
  // bloquerait la boucle d'événements et le shim n'aurait jamais sa réponse.
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [shimPath, ...(opts.args ?? [])], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        BOBY_HOOK_SOCK: opts.sock ?? SOCK,
        BOBY_HOOK_RUN: "run-1",
        BOBY_HOOK_TOKEN: "tok-fixture",
        BOBY_HOOK_SHIM_TIMEOUT_MS: "400",
        ...(opts.env ?? {}),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { stdout += d; });
    child.stderr.on("data", (d: string) => { stderr += d; });
    child.on("close", (status) => resolve({ stdout, stderr, status, ms: Date.now() - start }));
    child.stdin.end(typeof payload === "string" ? payload : JSON.stringify(payload));
  });
}

async function waitFrames(n: number): Promise<void> {
  for (let i = 0; i < 100 && bridge.frames.length < n; i += 1) {
    await new Promise((res) => setTimeout(res, 10));
  }
}

const PRE_TOOL = {
  session_id: "sess-1",
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: { file_path: "/tmp/x", content: "hello" },
};

test("writeShim : fichier shim.cjs en 0555 (lisible par l'agent 65532 de la cage), source CommonJS autonome", () => {
  assert.equal(shimPath, join(ROOT, SHIM_FILENAME));
  assert.equal(statSync(shimPath).mode & 0o777, 0o555);
  const src = readFileSync(shimPath, "utf8");
  assert.match(src, /require\("node:net"\)/);
  assert.doesNotMatch(src, /\bimport\s/, "pas d'ESM : le shim doit tourner partout en .cjs");
});

test("shim : trame NDJSON {v, run_id, token, hook} et réponse relayée octet pour octet", async () => {
  bridge.frames.length = 0;
  const reply = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"test  espaces\\u00e9"}}\n';
  bridge.respond = (_frame, socket) => socket.end(reply);
  const r = await runShim(PRE_TOOL);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, reply);
  assert.equal(bridge.frames.length, 1);
  const frame = JSON.parse(bridge.frames[0]) as Record<string, unknown>;
  assert.deepEqual(frame, { v: 1, run_id: "run-1", token: "tok-fixture", hook: PRE_TOOL });
});

test("shim : réponse {} relayée telle quelle, exit 0", async () => {
  bridge.respond = (_f, socket) => socket.end("{}\n");
  const r = await runShim({ hook_event_name: "Stop", session_id: "s" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "{}\n");
});

test("shim : socket absent → observabilité : stdout vide, exit 0 (fail-open)", async () => {
  const r = await runShim(PRE_TOOL, { sock: join(ROOT, "absent.sock") });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("shim : socket absent + --enforce + PreToolUse → deny motivé (fail-closed), exit 0", async () => {
  const r = await runShim(PRE_TOOL, { sock: join(ROOT, "absent.sock"), args: ["--enforce"] });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: Record<string, string> };
  assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /pont boby injoignable/);
});

test("shim : socket absent + --enforce sur un autre événement → stdout vide (le deny ne vaut que PreToolUse)", async () => {
  const r = await runShim({ hook_event_name: "Stop" }, { sock: join(ROOT, "absent.sock"), args: ["--enforce"] });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("shim : serveur muet → délai borné puis stdout vide (observe) ou deny (enforce)", async () => {
  bridge.respond = () => { /* ne répond jamais */ };
  const observe = await runShim(PRE_TOOL);
  assert.equal(observe.status, 0);
  assert.equal(observe.stdout, "");
  assert.ok(observe.ms < 5000, `délai ${observe.ms} ms`);
  const enforce = await runShim(PRE_TOOL, { args: ["--enforce"] });
  assert.equal(enforce.status, 0);
  assert.match(enforce.stdout, /"permissionDecision":"deny"/);
  assert.match(enforce.stdout, /délai/);
});

test("shim : réponse de REJET du pont → deny motivé en enforce PreToolUse, stdout vide sinon (jamais relayée au CLI)", async () => {
  // Revue Codex PR #196 (P1) : un rejet protocolaire (trame trop grosse, run inconnu, erreur
  // interne) ne doit jamais valoir « allow » en enforce.
  bridge.respond = (_f, socket) => socket.end('{"boby_rejected":true,"reason":"tool_input > 64 Kio"}\n');
  const enforce = await runShim(PRE_TOOL, { args: ["--enforce"] });
  assert.equal(enforce.status, 0);
  const out = JSON.parse(enforce.stdout) as { hookSpecificOutput: Record<string, string> };
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /pont boby : tool_input > 64 Kio/);
  const observe = await runShim(PRE_TOOL);
  assert.equal(observe.status, 0);
  assert.equal(observe.stdout, "", "observabilité : fail-open, rien sur stdout");
  const stop = await runShim({ hook_event_name: "Stop" }, { args: ["--enforce"] });
  assert.equal(stop.stdout, "", "le deny ne vaut que PreToolUse");
  // Sans motif lisible, un motif générique.
  bridge.respond = (_f, socket) => socket.end('{"boby_rejected":true}\n');
  assert.match((await runShim(PRE_TOOL, { args: ["--enforce"] })).stdout, /trame rejetée/);
});

test("shim : serveur qui ferme sans répondre → deny en enforce, vide en observe", async () => {
  bridge.respond = (_f, socket) => socket.destroy();
  assert.equal((await runShim(PRE_TOOL)).stdout, "");
  assert.match((await runShim(PRE_TOOL, { args: ["--enforce"] })).stdout, /"permissionDecision":"deny"/);
});

test("shim : stdin illisible → rien sur stdout, exit 0, aucune trame", async () => {
  bridge.frames.length = 0;
  const r = await runShim("ceci n'est pas du JSON", { args: ["--enforce"] });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(bridge.frames.length, 0);
});

test("shim : env incomplet (pas de jeton) → aucune trame, deny seulement en enforce PreToolUse", async () => {
  bridge.frames.length = 0;
  const r = await runShim(PRE_TOOL, { env: { BOBY_HOOK_TOKEN: "" } });
  assert.equal(r.stdout, "");
  const e = await runShim(PRE_TOOL, { env: { BOBY_HOOK_TOKEN: "" }, args: ["--enforce"] });
  assert.match(e.stdout, /non configuré/);
  assert.equal(bridge.frames.length, 0);
});

test("shim --status : imprime `ctx NNk/NNNk (P %)` sans attendre, trame Status envoyée", async () => {
  bridge.frames.length = 0;
  bridge.respond = () => { /* fire-and-forget : jamais de réponse */ };
  const r = await runShim({
    session_id: "sess-9",
    cost: { total_cost_usd: 0.42, total_duration_ms: 1200 },
    context_window: {
      total_input_tokens: 120_000,
      total_output_tokens: 3_000,
      context_window_size: 200_000,
      used_percentage: 21,
      current_usage: { input_tokens: 1_000, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 39_000, output_tokens: 10 },
    },
  }, { args: ["--status"] });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "ctx 42k/200k (21 %)");
  assert.ok(r.ms < 1500, `statusLine doit rendre la main vite (${r.ms} ms)`);
  await waitFrames(1);
  assert.equal(bridge.frames.length, 1);
  const frame = JSON.parse(bridge.frames[0]) as { hook: Record<string, unknown> };
  assert.equal(frame.hook.hook_event_name, "Status");
  assert.equal(frame.hook.session_id, "sess-9");
});

test("shim --status : sans current_usage, la jauge se rabat sur used_percentage ; sans fenêtre → `ctx ?`", async () => {
  bridge.respond = () => {};
  assert.equal(
    (await runShim({ context_window: { context_window_size: 1_000_000, used_percentage: 50 } }, { args: ["--status"] })).stdout,
    "ctx 500k/1000k (50 %)",
  );
  assert.equal((await runShim({ context_window: {} }, { args: ["--status"] })).stdout, "ctx ?");
  assert.equal((await runShim("pas du json", { args: ["--status"] })).stdout, "ctx ?");
});

test("shim --status : socket absent → la ligne de statut sort quand même, exit 0", async () => {
  const r = await runShim({ context_window: { context_window_size: 200_000, used_percentage: 10 } }, {
    args: ["--status", "--enforce"],
    sock: join(ROOT, "absent.sock"),
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "ctx 20k/200k (10 %)");
});
