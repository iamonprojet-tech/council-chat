// Spec 008 — test LIVE : un vrai `claude -p` avec `--settings` du pont.
//
// Sauté sauf opt-in explicite : BOBY_CLI_HOOKS_LIVE=1 ET binaire `claude` présent.
// Il consomme un tour de l'abonnement et dépend du réseau : il ne fait pas partie
// de la campagne `npm test` (qui n'exécute aucun CLI réel), il tranche la question
// ouverte de la spec (statusLine en -p ?) quand on le lance à la main :
//   BOBY_CLI_HOOKS_LIVE=1 node --test src/server/cli_hooks/live_claude.test.ts
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const CLAUDE = process.env.CLAUDE_CLI || "claude";
const claudePresent = spawnSync(CLAUDE, ["--version"], { encoding: "utf8", timeout: 15_000 }).status === 0;
const LIVE = process.env.BOBY_CLI_HOOKS_LIVE === "1" && claudePresent;

const TMP = mkdtempSync(join(tmpdir(), "boby-hk-live-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");

describe("pont hooks — claude -p réel avec --settings", { skip: !LIVE }, () => {
  type ServerEvent = import("../protocol.ts").ServerEvent;
  type Bridge = import("./server.ts").HookBridgeServer;
  const emitted: ServerEvent[] = [];
  let bridge: Bridge;

  before(async () => {
    const { HookBridgeServer } = await import("./server.ts");
    bridge = new HookBridgeServer({
      emit: (e) => { emitted.push(e); },
      runsRoot: join(TMP, "runs"),
      policy: { isHalted: () => false, dailyCostUsd: () => 0, dailyBudgetUsd: () => 0 },
    });
    await bridge.start(join(TMP, "b.sock"));
  });

  after(async () => {
    await bridge.stop();
    rmSync(TMP, { recursive: true, force: true });
  });

  it("SessionStart reçu, session_id du hook = result.session_id, statusLine observée ou documentée absente", async () => {
    const { getCliHookRun } = await import("./store.ts");
    const { ENV_PROFILES, safeEnv } = await import("../connectors/process.ts");
    const handle = bridge.registerRun({ runId: "live-1", kind: "chat", enforce: false });
    // Même env filtré que les sites de spawn de boby (PATH/HOME/… + ANTHROPIC_*/CLAUDE_*) + le pont.
    const env: NodeJS.ProcessEnv = { ...safeEnv(ENV_PROFILES.claude), ...handle.host.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    // spawn ASYNCHRONE obligatoire : le pont vit dans ce processus, un spawnSync
    // bloquerait la boucle d'événements et aucune trame ne serait jamais acceptée.
    const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(CLAUDE, ["-p", "Réponds exactement : OK", "--output-format", "json", "--model", "haiku", ...handle.host.args], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d: string) => { stdout += d; });
      child.stderr.on("data", (d: string) => { stderr += d; });
      const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
      child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
    handle.observeOutput(r.stdout);
    handle.finish(r.status);
    const result = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "{}") as { session_id?: string; is_error?: boolean; result?: string };
    assert.equal(r.status, 0, `exit ${r.status} — stderr: ${r.stderr.slice(0, 300)} — result: ${String(result.result).slice(0, 200)}`);
    assert.equal(result.is_error, false, String(result.result).slice(0, 200));
    const hooks = emitted.filter((e) => e.type === "cli.hook") as Array<Extract<ServerEvent, { type: "cli.hook" }>>;
    assert.ok(hooks.some((h) => h.event === "SessionStart"), `SessionStart absent ; événements : ${hooks.map((h) => h.event).join(",")}`);
    const states = emitted.filter((e) => e.type === "cli.state") as Array<Extract<ServerEvent, { type: "cli.state" }>>;
    assert.equal(states[0]?.state, "started");
    assert.equal(states[0]?.sessionId, result.session_id, "session_id du hook ≠ result.session_id");
    const row = getCliHookRun("live-1");
    assert.equal(row?.session_id, result.session_id);
    assert.ok((row?.cost_usd ?? -1) >= 0, "coût réel attendu depuis result");
    // Une trame Status renseigne context_size ; le repli result.usage laisse la fenêtre inconnue (null).
    if (row?.context_size === null) {
      console.log("statusLine non reçue en -p : la jauge se rabat sur result.usage (spec 008 §Risques).");
    } else {
      console.log(`statusLine reçue en -p (fenêtre ${row?.context_size} jetons).`);
    }
    console.log(`événements reçus : ${hooks.map((h) => h.event).join(" → ")}`);
  });
});
