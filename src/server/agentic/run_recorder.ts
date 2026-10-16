// L1.3 (frontier P1.x) — RunRecorder DB-backed.
//
// Pont entre la boucle (loop.ts, qui ne connaît que l'interface RunRecorder) et
// le store SQLite (store.ts). Module séparé pour éviter tout cycle d'import :
// loop.ts n'importe QUE des types de store.ts ; ce module importe les deux au
// runtime. La persistance est best-effort (loop.ts protège chaque appel par
// try/catch) — un échec DB ne casse jamais la boucle.

import type { RunRecorder } from "./loop.ts";
import { bureauObject } from "../bureau_object.ts";
import { redactText } from "../redact.ts";
import { emitLive } from "../live.ts";
import { appendEvent, getRun, updateRun } from "./store.ts";
import { bindRunToolResults } from "./tool_result_store.ts";
import { pushTrigger } from "../push/triggers.ts";
import { notifyInfo } from "../telegram/notify.ts";

/**
 * Coût du run : toujours estimé (jetons ≈ caractères / 4). Le coût réel des CLI
 * n'est pas fiable par run : un appel est arrêté dès son action capturée, avant
 * l'événement `result` qui le porte. Non mesuré : rien n'est écrit.
 */
const runCost = (usd: number | null) => (usd === null ? {} : { cost_usd: usd, cost_kind: "estimated" as const });

/** Recorder qui persiste events/pause/fin du run `runId` en DB. */
export function dbRecorder(runId: string): RunRecorder {
  const run = getRun(runId);
  if (!run) throw new Error("Run introuvable pour le recorder");
  // WebSocket seulement : ni `args` ni résultat ; l'objet court n'est jamais écrit en base.
  const live = (e: { fn_name: string; phase: "start" | "end"; ok?: boolean; object?: string }): void => {
    emitLive({
      type: "agentic.tool",
      runId,
      agentIds: run.agent_ids,
      fnName: redactText(e.fn_name).slice(0, 128),
      phase: e.phase,
      ...(e.ok === undefined ? {} : { ok: e.ok }),
      at: new Date().toISOString(),
      ...(e.object ? { object: e.object } : {}),
    });
  };
  return {
    run_id: runId,
    results: bindRunToolResults(run.id, run.user_id, run.conversation_id),
    onEvent(e) {
      // Outil inconnu : le nom vient librement du modèle, jamais diffusé.
      live({ fn_name: e.tool_id === null ? "outil_inconnu" : e.fn_name, phase: "end", ok: e.ok });
      appendEvent(runId, {
        iteration: e.iteration,
        fn_name: e.fn_name,
        tool_id: e.tool_id,
        args: e.args,
        ok: e.ok,
        blocked_by_safety: e.blocked_by_safety,
        error: e.error,
        result_preview: e.result_preview,
      });
    },
    onToolStart(e) {
      live({ fn_name: e.fn_name, phase: "start", object: bureauObject(e.tool_id, e.args) });
    },
    onCost(usd) {
      updateRun(runId, runCost(usd));
    },
    onPause(p) {
      updateRun(runId, {
        status: "needs_confirm",
        messages: p.messages,
        pending: p.pending,
        confirm_id: p.confirm_id,
        pending_tool_id: p.pending_tool_id,
        iterations: p.iterations,
        tool_calls: p.tool_calls,
        ...runCost(p.cost_usd),
      });
    },
    onTerminal(t) {
      updateRun(runId, {
        status: t.status,
        messages: t.messages,
        pending: null,
        confirm_id: null,
        pending_tool_id: null,
        final_text: t.final_text,
        error: t.error ?? null,
        iterations: t.iterations,
        tool_calls: t.tool_calls,
        ...runCost(t.cost_usd),
        finished_at: new Date().toISOString(),
      });
    },
    // Spec 007 — palier + motif sur le run (badge cockpit) ; notifications
    // best-effort : push dès `constrained` (tag `guard-<run_id>`, dédupliqué
    // 60 s par la spec 003), push + Telegram à `stopped`.
    onGuard(g) {
      updateRun(runId, { guard_level: g.level, guard_reason: g.reason });
      // Bureau v3 : palier en direct, seule voie de diffusion pour tout run agentique (autonome ou de mission).
      emitLive({ type: "run.guard", surface: "agentic", runId, level: g.level, reason: g.reason });
      if (g.level !== "constrained" && g.level !== "stopped") return;
      const short = runId.slice(0, 8);
      const detail = g.reason ? ` : ${g.reason}` : "";
      pushTrigger({
        title: g.level === "stopped" ? "Garde-fou boby : run arrêté" : "Garde-fou boby : run bridé",
        body: `Run ${short} — palier ${g.level}${detail}`,
        tag: g.level === "stopped" ? `guard-${runId}-stopped` : `guard-${runId}`,
        url: "/",
      });
      if (g.level === "stopped") {
        void notifyInfo(`⛔ Garde-fou boby : run ${short} arrêté${detail}`).catch(() => undefined);
      }
    },
  };
}
