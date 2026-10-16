// Bureau v3 : instantané en mémoire des actions en cours (montage tardif, reconnexion).
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-bureau-actions-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.NODE_ENV = "test";

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession } = await import("./db.ts");
const { emitLive } = await import("./live.ts");
const { bureauActions, noteBureauAction } = await import("./bureau_actions.ts");
import type { ServerEvent } from "./protocol.ts";
after(() => rmSync(TMP, { recursive: true, force: true }));

const hook = (runId: string, event: string, extra: Record<string, unknown> = {}) =>
  ({ type: "cli.hook", runId, kind: "chat", seq: 1, ts: "", event, agent: "claude", toolName: "Read", ...extra }) as ServerEvent;
const state = (runId: string, st: string) => ({ type: "cli.state", runId, state: st, agent: "claude" }) as ServerEvent;
const tool = (runId: string, phase: "start" | "end") =>
  ({ type: "agentic.tool", runId, agentIds: ["gemini"], fnName: "filesystem__read_text_file", phase, at: "", ...(phase === "start" ? { object: "plan.md" } : {}) }) as ServerEvent;
const runs = (now?: number): string[] => bureauActions(now).map(({ event: e }) => `${e.type}:${(e as { runId: string }).runId}`);

test("route : un outil commencé avant l'ouverture du Bureau est relu, session exigée", async () => {
  const { app } = await buildApp({ port: 0, labIsolated: true });
  try {
    emitLive(tool("avant", "start")); // passe par la diffusion WebSocket comme en vrai
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    assert.equal((await app.inject({ method: "GET", url: "/api/bureau/actions" })).statusCode, 401);
    const res = await app.inject({ method: "GET", url: "/api/bureau/actions", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    const mine = res.json().events.filter((x: { event: { runId: string } }) => x.event.runId === "avant");
    assert.deepEqual(mine.map((x: { event: unknown }) => x.event), [JSON.parse(JSON.stringify(tool("avant", "start")))]);
    assert.ok(mine[0].ageMs >= 0 && mine[0].ageMs < 5_000);
    emitLive(tool("avant", "end"));
    const done = await app.inject({ method: "GET", url: "/api/bureau/actions", headers: { cookie } });
    assert.equal(done.json().events.some((x: { event: { runId: string } }) => x.event.runId === "avant"), false);
  } finally {
    await app.close();
  }
});

test("début gardé, fin retirée ; fin de run ; IA inconnue ignorée ; périmé oublié ; taille bornée", () => {
  const T = 1_000_000;
  noteBureauAction(hook("h", "PreToolUse"), T);
  noteBureauAction(hook("x", "PreToolUse", { agent: undefined }), T);
  assert.deepEqual(runs(T), ["cli.hook:h"]);
  noteBureauAction(hook("h", "PostToolUse"), T);
  assert.deepEqual(runs(T), []);
  // Une action par run, comme le réducteur du client : l'état montré remplace l'outil, la reprise l'efface.
  noteBureauAction(hook("h", "PreToolUse"), T);
  noteBureauAction(state("h", "compacting"), T);
  assert.deepEqual(runs(T), ["cli.state:h"]);
  noteBureauAction(state("h", "working"), T);
  assert.deepEqual(runs(T), []);
  noteBureauAction(hook("h", "PreToolUse"), T);
  noteBureauAction(state("h", "working"), T);
  assert.deepEqual(runs(T), ["cli.hook:h"], "« au travail » n'efface pas un outil");
  // Outils en parallèle : seule la fin de l'outil gardé le retire.
  noteBureauAction(hook("p", "PreToolUse", { toolUseId: "A" }), T);
  noteBureauAction(hook("p", "PreToolUse", { toolUseId: "B" }), T);
  noteBureauAction(hook("p", "PostToolUse", { toolUseId: "A" }), T);
  assert.deepEqual(runs(T), ["cli.hook:h", "cli.hook:p"]);
  noteBureauAction(hook("p", "PostToolUseFailure", { toolUseId: "B" }), T);
  noteBureauAction(state("h", "ended"), T);
  assert.deepEqual(runs(T), []);
  // Refus : montré comme au direct, jusqu'à la fin du run.
  noteBureauAction(hook("d", "PreToolUse", { decision: "deny" }), T);
  assert.deepEqual(bureauActions(T + 120_000).map((x) => x.ageMs), [120_000]);
  assert.deepEqual(runs(T + 120_001), []);
  // Pause du fournisseur : le client efface toutes les actions de l'IA, l'instantané aussi.
  noteBureauAction(hook("c1", "PreToolUse"), T);
  noteBureauAction(tool("g1", "start"), T);
  noteBureauAction({ type: "quota.update", provider: { id: "claude", windows: [{ used_pct: 80 }] } } as unknown as ServerEvent, T);
  assert.deepEqual(runs(T), ["cli.hook:c1", "agentic.tool:g1"]);
  noteBureauAction({ type: "quota.update", provider: { id: "claude", windows: [{ used_pct: 100 }] } } as unknown as ServerEvent, T);
  noteBureauAction({ type: "cooldown", connectorId: "gemini", connectorName: "Gemini", reason: "", until: T } as ServerEvent, T);
  assert.deepEqual(runs(T), []);
  for (let i = 0; i < 250; i++) noteBureauAction(tool(`a${i}`, "start"), T);
  const kept = runs(T);
  assert.equal(kept.length, 200);
  assert.equal(kept[0], "agentic.tool:a50");
  for (let i = 0; i < 250; i++) noteBureauAction(tool(`a${i}`, "end"), T);
  assert.deepEqual(runs(T), []);
});
