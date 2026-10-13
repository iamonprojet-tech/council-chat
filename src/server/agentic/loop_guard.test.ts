// Spec 007 — garde-fou gradué ancré dans la boucle agentique (driver + dispatch
// mockés, zéro réseau). Patron loop.test.ts : MockDriver scripté, bundle minimal.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-loop-guard-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_GATEWAY_KEY = "a".repeat(64);

const { runAgenticLoop, resumeAgenticLoop } = await import("./loop.ts");
const { db, setSetting } = await import("../db.ts");
const { runCostLedger } = await import("../guard/run_guard.ts");
const { upsertEntry, _resetForTest: resetToolsRegistry } = await import("../mcp/gateway/tools_registry.ts");
const { decideConfirm } = await import("../mcp/gateway/human_confirm.ts");

type Driver = Parameters<typeof runAgenticLoop>[0]["driver"];
type Dispatch = NonNullable<Parameters<typeof runAgenticLoop>[0]["dispatch"]>;
type Bundle = NonNullable<Parameters<typeof runAgenticLoop>[0]["toolSpecs"]>;
type Recorder = NonNullable<Parameters<typeof runAgenticLoop>[0]["recorder"]>;
type Resp = Awaited<ReturnType<Driver["complete"]>>;
type Messages = Parameters<Driver["complete"]>[0];

const GUARD_PREFIX = "[Garde-fou boby";

class MockDriver {
  readonly model: string;
  readonly identity?: { version: 1; provider: "simulation"; model: string };
  calls = 0;
  /** Nombre de messages de pilotage visibles par le modèle à CHAQUE tour. */
  readonly guardMessagesPerCall: number[] = [];
  private readonly queue: Resp[];
  constructor(queue: Resp[], model = "mock-driver", simulation = false) {
    this.queue = queue;
    this.model = model;
    if (simulation) this.identity = { version: 1, provider: "simulation", model };
  }
  async complete(messages: Messages): Promise<Resp> {
    this.calls++;
    this.guardMessagesPerCall.push(guardMessages(messages).length);
    const n = this.queue.shift();
    if (!n) throw new Error("mock driver exhausted");
    return n;
  }
}

function guardMessages(messages: Messages): string[] {
  return messages
    .filter((m) => m.role === "user" && typeof m.content === "string" && m.content.startsWith(GUARD_PREFIX))
    .map((m) => m.content as string);
}

function call(name: string, args: Record<string, unknown>, id: string): Resp {
  return { content: "", thinking: "", tool_calls: [{ id, name, arguments: JSON.stringify(args) }], finish_reason: "tool_calls" };
}
function calls(list: Array<[string, Record<string, unknown>, string]>): Resp {
  return {
    content: "",
    thinking: "",
    tool_calls: list.map(([name, args, id]) => ({ id, name, arguments: JSON.stringify(args) })),
    finish_reason: "tool_calls",
  };
}
function finalText(text: string): Resp {
  return { content: text, thinking: "", tool_calls: [], finish_reason: "stop" };
}
function bundleFor(map: Record<string, string>): Bundle {
  return {
    specs: Object.keys(map).map((name) => ({ type: "function" as const, function: { name, description: "", parameters: {} } })),
    reverseMap: new Map(Object.entries(map)),
    flatFns: new Set(Object.keys(map)),
  };
}
const TOOLS = bundleFor({
  filesystem__read_file: "filesystem.read_file",
  filesystem__write_file: "filesystem.write_file",
  tavily__search: "tavily.search",
});

function fakeRecorder(runId = "run-guard-test") {
  const guards: Array<{ level: string; reason: string | null }> = [];
  const terminals: Array<{ status: string; error?: string }> = [];
  const recorder: Recorder = {
    run_id: runId,
    onEvent() {},
    onPause() {},
    onTerminal(t) { terminals.push({ status: t.status, error: t.error }); },
    onGuard(g) { guards.push({ level: g.level, reason: g.reason }); },
  };
  return { recorder, guards, terminals };
}

function guardAudits(runId: string): Array<Record<string, unknown>> {
  return (db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind='agentic.guard' AND json_extract(payload_json,'$.run_id')=? ORDER BY rowid",
  ).all(runId) as Array<{ payload_json: string }>).map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);
}

const ctx = { user_id: "bibi" };
let n = 0;
function convId(): string {
  n++;
  return `agentic:guard-${n}`;
}

beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'guard.%' OR key='autonomy.halt' OR key='agentic.cost.max_usd_per_run'").run();
  db.prepare("DELETE FROM daily_agent_calls").run();
  runCostLedger._resetForTest();
});

describe("loop × garde-fou — appels identiques", () => {
  it("3 appels identiques réussis → message de pilotage présent UNE fois avant le 4e tour, sans valeur d'argument", async () => {
    const args = { path: "/srv/boby/CONFIDENTIEL.txt" };
    const driver = new MockDriver([
      call("filesystem__read_file", args, "c1"),
      call("filesystem__read_file", args, "c2"),
      call("filesystem__read_file", args, "c3"),
      finalText("Résumé : j'ai relu trois fois le même fichier, je conclus."),
    ]);
    const dispatch: Dispatch = async () => ({ ok: true, data: { content: "lorem" } });
    const { recorder, guards } = fakeRecorder("run-repeat");
    const res = await runAgenticLoop({ ...ctx, goal: "lis le fichier", conversation_id: convId(),
      driver: driver as unknown as Driver, dispatch, toolSpecs: TOOLS, recorder });
    assert.equal(res.status, "done");
    assert.equal(driver.calls, 4);
    assert.deepEqual(driver.guardMessagesPerCall, [0, 0, 0, 1], "aucun message avant les tours 1-3, un seul avant le 4e");
    // Relire trois fois le même fichier : série identique ET aucune horloge de
    // progrès n'avance depuis deux battements — les deux motifs sont nommés.
    assert.deepEqual(guards.map((g) => g.level), ["steering"]);
    assert.equal(guards[0]!.reason, "appels d'outil identiques répétés (3× filesystem.read_file) ; aucun progrès depuis 2 battements");
    const audits = guardAudits("run-repeat");
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.from, "healthy");
    assert.equal(audits[0]!.to, "steering");
    assert.deepEqual(audits[0]!.trigger, ["repeated_calls", "no_progress"]);
    assert.equal(audits[0]!.beat, 4);
    assert.doesNotMatch(JSON.stringify(audits), /CONFIDENTIEL/, "jamais la valeur d'un argument dans l'audit");
  });

  it("guard.enabled=false → aucun message, aucun palier", async () => {
    setSetting("guard.enabled", "false");
    const driver = new MockDriver([
      call("filesystem__read_file", { path: "a" }, "c1"),
      call("filesystem__read_file", { path: "a" }, "c2"),
      call("filesystem__read_file", { path: "a" }, "c3"),
      call("filesystem__read_file", { path: "a" }, "c4"),
      finalText("fin"),
    ]);
    const { recorder, guards } = fakeRecorder("run-off");
    const res = await runAgenticLoop({ ...ctx, goal: "x", conversation_id: convId(), driver: driver as unknown as Driver,
      dispatch: async () => ({ ok: true, data: 1 }), toolSpecs: TOOLS, recorder });
    assert.equal(res.status, "done");
    assert.deepEqual(driver.guardMessagesPerCall, [0, 0, 0, 0, 0]);
    assert.deepEqual(guards, []);
  });

  it("simulation : coût 0, aucune dépense comptabilisée, garde-fou tout de même évalué", async () => {
    const driver = new MockDriver([
      call("filesystem__read_file", { path: "a" }, "c1"),
      call("filesystem__read_file", { path: "a" }, "c2"),
      call("filesystem__read_file", { path: "a" }, "c3"),
      finalText("fin"),
    ], "simulation:local", true);
    const { recorder, guards } = fakeRecorder("run-sim");
    const res = await runAgenticLoop({ ...ctx, goal: "x", conversation_id: convId(), driver: driver as unknown as Driver,
      dispatch: async () => ({ ok: true, data: 1 }), toolSpecs: TOOLS, recorder, test_mode: true });
    assert.equal(res.status, "done");
    assert.deepEqual(guards.map((g) => g.level), ["steering"]);
    const rows = db.prepare("SELECT COUNT(*) AS n FROM daily_agent_calls WHERE kind='agentic'").get() as { n: number };
    assert.equal(rows.n, 0);
  });
});

describe("loop × garde-fou — erreurs consécutives et palier constrained", () => {
  // 5 tours d'erreurs DIFFÉRENTES sur le même outil (failureKey ne coupe que les
  // échecs identiques) : steering au 5e tour, constrained au 6e.
  function erroringTurns(): Resp[] {
    return [1, 2, 3, 4, 5].map((i) => call("tavily__search", { q: `requête ${i}` }, `e${i}`));
  }
  const errorDispatch = (seen: string[]): Dispatch => async (tool_id, args) => {
    seen.push(tool_id);
    if (tool_id === "tavily.search") return { ok: false, error: `échec ${String((args as { q: string }).q)}` };
    return { ok: true, data: { content: "ok" } };
  };

  it("4 erreurs → steering, 5e → constrained : write_file refusé par résultat synthétique, read_file dispatché", async () => {
    const driver = new MockDriver([
      ...erroringTurns(),
      calls([
        ["filesystem__write_file", { path: "/w/out.txt", content: "x" }, "w1"],
        ["filesystem__read_file", { path: "/w/in.txt" }, "r1"],
      ]),
      finalText("Je conclus en lecture seule."),
    ]);
    const seen: string[] = [];
    const { recorder, guards, terminals } = fakeRecorder("run-constrained");
    const res = await runAgenticLoop({ ...ctx, goal: "cherche puis écris", conversation_id: convId(),
      driver: driver as unknown as Driver, dispatch: errorDispatch(seen), toolSpecs: TOOLS, recorder, maxIterations: 12 });
    assert.equal(res.status, "done", res.error);
    assert.deepEqual(driver.guardMessagesPerCall, [0, 0, 0, 0, 1, 2, 2], "pilotage avant le 5e tour, palier constrained avant le 6e");
    assert.deepEqual(guards.map((g) => g.level), ["steering", "constrained", "steering"]);
    assert.match(guards[0]!.reason ?? "", /erreurs d'outil consécutives \(4\)/);
    assert.ok(!seen.includes("filesystem.write_file"), "l'outil à effet de bord n'est jamais dispatché");
    assert.ok(seen.includes("filesystem.read_file"), "l'outil de lecture est toujours dispatché");
    const refused = res.tool_events.find((e) => e.tool_id === "filesystem.write_file");
    assert.equal(refused?.ok, false);
    assert.equal(refused?.error, "garde-fou : palier constrained — outil à effet de bord refusé");
    const synthetic = db.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE kind='agentic.guard_refused' AND json_extract(payload_json,'$.tool_id')='filesystem.write_file'",
    ).get() as { n: number };
    assert.equal(synthetic.n, 1);
    assert.equal(terminals.length, 1);
    assert.equal(terminals[0]!.status, "done");
  });

  it("sans hard_stop : constrained puis ≥ 3 tours de lecture, retour à healthy après deux battements sains, done, maxIterations intact", async () => {
    const driver = new MockDriver([
      ...erroringTurns(),
      call("filesystem__read_file", { path: "/r/1" }, "r1"),
      call("filesystem__read_file", { path: "/r/2" }, "r2"),
      call("filesystem__read_file", { path: "/r/3" }, "r3"),
      finalText("Terminé en lecture seule."),
    ]);
    const seen: string[] = [];
    const { recorder, guards } = fakeRecorder("run-recover");
    // 9 tours exactement : si le palier constrained avait réduit maxIterations à
    // iteration+2 (arrêt dur déguisé, finding Codex #193), le run mourrait en
    // max_iterations avant le 8e tour.
    const res = await runAgenticLoop({ ...ctx, goal: "cherche puis lis", conversation_id: convId(),
      driver: driver as unknown as Driver, dispatch: errorDispatch(seen), toolSpecs: TOOLS, recorder, maxIterations: 9 });
    assert.equal(res.status, "done", res.error);
    assert.equal(res.iterations, 9);
    assert.equal(seen.filter((t) => t === "filesystem.read_file").length, 3, "trois tours de lecture après le palier");
    assert.deepEqual(guards.map((g) => g.level), ["steering", "constrained", "steering", "healthy"]);
    assert.equal(guards[3]!.reason, null);
    assert.match(guards[2]!.reason ?? "", /récupération/);
  });

  // Finding Codex #197 [P2] : `guard.enabled=false` posé pendant un palier
  // constrained supprimait tout battement, y compris celui qui ramène à healthy ;
  // le dispatch, qui ne lit que `deps.guard.level`, refusait les écritures
  // jusqu'à la fin du run malgré la désactivation explicite.
  it("guard.enabled coupé pendant constrained → dernier battement vers healthy (publié), write_file de nouveau dispatché, plus aucun battement", async () => {
    const driver = new MockDriver([
      ...erroringTurns(),
      // Tour 6 (constrained) : lecture autorisée ; son dispatch coupe le garde-fou.
      call("filesystem__read_file", { path: "/r/1" }, "r1"),
      // Tour 7 : l'écriture doit repartir, le garde-fou étant désactivé.
      call("filesystem__write_file", { path: "/w/out.txt", content: "x" }, "w1"),
      finalText("fin"),
    ]);
    const seen: string[] = [];
    const dispatch: Dispatch = async (tool_id, args) => {
      seen.push(tool_id);
      if (tool_id === "tavily.search") return { ok: false, error: `échec ${String((args as { q: string }).q)}` };
      if (tool_id === "filesystem.read_file") setSetting("guard.enabled", "false");
      return { ok: true, data: { content: "ok" } };
    };
    const refusedWrites = (): number => (db.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE kind='agentic.guard_refused' AND json_extract(payload_json,'$.tool_id')='filesystem.write_file'",
    ).get() as { n: number }).n;
    const refusedBefore = refusedWrites();
    const { recorder, guards } = fakeRecorder("run-hot-off");
    const res = await runAgenticLoop({ ...ctx, goal: "cherche, lis, écris", conversation_id: convId(),
      driver: driver as unknown as Driver, dispatch, toolSpecs: TOOLS, recorder, maxIterations: 12 });
    assert.equal(res.status, "done", res.error);
    assert.deepEqual(guards.map((g) => g.level), ["steering", "constrained", "healthy"]);
    assert.equal(guards[2]!.reason, null);
    assert.ok(seen.includes("filesystem.write_file"), "garde-fou désactivé : l'outil à effet de bord est dispatché");
    assert.equal(refusedWrites(), refusedBefore, "aucun refus synthétique après la désactivation");
    assert.deepEqual(driver.guardMessagesPerCall, [0, 0, 0, 0, 1, 2, 2, 2], "aucun nouveau message après la désactivation");
    const audits = guardAudits("run-hot-off");
    assert.deepEqual(audits.map((a) => [a.from, a.to]), [["healthy", "steering"], ["steering", "constrained"], ["constrained", "healthy"]]);
    assert.deepEqual(audits[2]!.trigger, []);
  });

  it("hard_stop=true → statut guard_stopped, onTerminal appelé, audit agentic.guard to:stopped", async () => {
    setSetting("guard.hard_stop", "true");
    const same = { path: "/même/fichier" };
    const driver = new MockDriver([
      call("filesystem__read_file", same, "c1"),
      call("filesystem__read_file", same, "c2"),
      call("filesystem__read_file", same, "c3"),
      call("filesystem__read_file", same, "c4"),
      call("filesystem__read_file", same, "c5"),
      finalText("jamais atteint"),
    ]);
    const { recorder, guards, terminals } = fakeRecorder("run-stop");
    const res = await runAgenticLoop({ ...ctx, goal: "boucle", conversation_id: convId(), driver: driver as unknown as Driver,
      dispatch: async () => ({ ok: true, data: 1 }), toolSpecs: TOOLS, recorder, maxIterations: 20 });
    assert.equal(res.status, "guard_stopped");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /garde-fou : palier stopped/);
    assert.equal(driver.calls, 5, "steering avant le 4e tour, constrained avant le 5e, stopped au battement suivant");
    assert.deepEqual(guards.map((g) => g.level), ["steering", "constrained", "stopped"]);
    assert.deepEqual(terminals, [{ status: "guard_stopped", error: res.error }]);
    const audits = guardAudits("run-stop");
    assert.deepEqual(audits.map((a) => a.to), ["steering", "constrained", "stopped"]);
  });
});

describe("loop × garde-fou — priorité des kill-switchs existants", () => {
  it("halt posé pendant le run → aborted, aucun message de pilotage", async () => {
    const same = { path: "/x" };
    const driver = new MockDriver([
      call("filesystem__read_file", same, "c1"),
      call("filesystem__read_file", same, "c2"),
      call("filesystem__read_file", same, "c3"),
      finalText("jamais atteint"),
    ]);
    let dispatched = 0;
    const dispatch: Dispatch = async () => {
      dispatched++;
      if (dispatched === 3) setSetting("autonomy.halt", "1");
      return { ok: true, data: 1 };
    };
    const { recorder, guards } = fakeRecorder("run-halt");
    try {
      const res = await runAgenticLoop({ ...ctx, goal: "x", conversation_id: convId(), driver: driver as unknown as Driver,
        dispatch, toolSpecs: TOOLS, recorder });
      assert.equal(res.status, "aborted");
      assert.equal(driver.calls, 3);
      assert.deepEqual(driver.guardMessagesPerCall, [0, 0, 0]);
      assert.deepEqual(guards, [], "le halt prime : aucun battement n'a eu lieu après le 3e appel");
    } finally {
      setSetting("autonomy.halt", "0");
    }
  });

  it("2 échecs identiques → failureKey coupe en premier, même avec guard.repeated_calls=2", async () => {
    setSetting("guard.repeated_calls", "2");
    const driver = new MockDriver([
      call("filesystem__read_file", { path: "/absent" }, "c1"),
      call("filesystem__read_file", { path: "/absent" }, "c2"),
      finalText("jamais atteint"),
    ]);
    const { recorder, guards } = fakeRecorder("run-failurekey");
    const res = await runAgenticLoop({ ...ctx, goal: "x", conversation_id: convId(), driver: driver as unknown as Driver,
      dispatch: async () => ({ ok: false, error: "ENOENT" }), toolSpecs: TOOLS, recorder });
    assert.equal(res.status, "error");
    assert.match(res.error ?? "", /2 fois/);
    assert.equal(driver.calls, 2);
    assert.deepEqual(guards, []);
  });

  it("75 % du plafond $ → steering ; 100 % → cost_exceeded inchangé ; dépense enregistrée en daily_agent_calls kind=agentic", async () => {
    setSetting("agentic.cost.max_usd_per_run", "0.2");
    // Modèle « opus » (15 $/M en entrée) + objectif de 40 000 caractères ≈ 0,15 $ par tour :
    // ≥ 75 % du cap après le 1er tour, ≥ 100 % après le 2e.
    const driver = new MockDriver([
      call("filesystem__read_file", { path: "/a" }, "c1"),
      call("filesystem__read_file", { path: "/b" }, "c2"),
      call("filesystem__read_file", { path: "/c" }, "c3"),
      finalText("jamais atteint"),
    ], "test-opus-pricing");
    const { recorder, guards } = fakeRecorder("run-cost");
    const res = await runAgenticLoop({ ...ctx, goal: "x".repeat(40_000), conversation_id: convId(),
      driver: driver as unknown as Driver, dispatch: async () => ({ ok: true, data: 1 }), toolSpecs: TOOLS, recorder });
    assert.equal(res.status, "cost_exceeded");
    assert.equal(driver.calls, 2);
    assert.deepEqual(driver.guardMessagesPerCall, [0, 1]);
    assert.deepEqual(guards.map((g) => g.level), ["steering"]);
    assert.match(guards[0]!.reason ?? "", /75 % du plafond \$ du run/);
    const row = db.prepare("SELECT agent, count, estimated_usd FROM daily_agent_calls WHERE kind='agentic'").get() as
      { agent: string; count: number; estimated_usd: number } | undefined;
    assert.equal(row?.agent, "claude");
    assert.equal(row?.count, 2);
    assert.ok((row?.estimated_usd ?? 0) > 0.2);
  });
});

describe("loop × garde-fou — registre des runs actifs (pause / reprise)", () => {
  // Finding Codex #197 [P2] : une pause `needs_confirm` quittait la boucle sans
  // `terminal()`, seul endroit qui retirait le run du registre de blâme ; la
  // reprise créait une clé neuve. L'entrée orpheline, plus dépensière que les
  // runs réellement actifs, rendait `isTopSpender` faux pour tous : le
  // déclencheur budget quotidien ne protégeait plus personne.
  it("needs_confirm → le run sort du registre ; la reprise restaure sa dépense (blâme exact) puis l'oublie au terminal", async () => {
    resetToolsRegistry();
    upsertEntry({
      tool_id: "danger.delete", server_id: "x", description: "supprime",
      install_status: "ready", risk_level: "high", requires_confirm: true,
    });
    const bundle = bundleFor({ danger__delete: "danger.delete" });
    const conv = convId();
    const dispatch: Dispatch = async () => ({ ok: true, data: { deleted: true } });

    // Run A : un tour modèle coûteux (tarif « opus », objectif long) puis pause sur l'outil à confirmer.
    const captured: { paused: Parameters<Recorder["onPause"]>[0] | null } = { paused: null };
    const recA: Recorder = { run_id: "run-paused", onEvent() {}, onPause(p) { captured.paused = p; }, onTerminal() {} };
    const driverA = new MockDriver([call("danger__delete", { id: 7 }, "c1")], "test-opus-pricing");
    const resA = await runAgenticLoop({ ...ctx, goal: "x".repeat(4_000), conversation_id: conv,
      driver: driverA as unknown as Driver, dispatch, toolSpecs: bundle, recorder: recA });
    assert.equal(resA.status, "needs_confirm");
    const paused = captured.paused;
    assert.ok(paused, "le recorder a capturé la pause");
    const spentA = paused.pending.cost_usd ?? 0;
    assert.ok(spentA > 0, "le tour modèle a coûté");

    // Un rival actif moins dépensier doit être le plus dépensier dès que A est en pause.
    runCostLedger.note("rival", spentA / 2);
    assert.equal(runCostLedger.isTopSpender("rival"), true, "le run en pause n'est plus actif : il ne masque plus le blâme");

    // Reprise : budget quotidien = dépense du jour (= A) ⇒ 80 % atteints ; seul le
    // plus dépensier est blâmé. A doit l'être (dépense passée restaurée), pas le rival.
    process.env.BOBY_DAILY_BUDGET_USD = String(spentA);
    try {
      const confirmId = resA.needs_confirm!.confirm_id;
      assert.equal(decideConfirm(confirmId, ctx.user_id, "approved").ok, true);
      const driverB = new MockDriver([finalText("Ressource supprimée.")], "test-opus-pricing");
      const { recorder: recB, guards } = fakeRecorder("run-resumed");
      const resB = await resumeAgenticLoop({ ...ctx, conversation_id: conv, driver: driverB as unknown as Driver,
        messages: paused.messages, pending: paused.pending, headDecision: "approved", confirm_id: confirmId,
        dispatch, toolSpecs: bundle, recorder: recB });
      assert.equal(resB.status, "done", resB.error);
      assert.deepEqual(guards.map((g) => g.level), ["steering"]);
      assert.match(guards[0]!.reason ?? "", /80 % du budget quotidien atteint \(run le plus dépensier\)/);
      assert.deepEqual(driverB.guardMessagesPerCall, [1]);
    } finally {
      delete process.env.BOBY_DAILY_BUDGET_USD;
    }
    // Terminal de la reprise : A est oublié, le rival redevient seul en lice.
    assert.equal(runCostLedger.isTopSpender("rival"), true);
  });
});
