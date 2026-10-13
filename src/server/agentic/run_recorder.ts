// L1.3 (frontier P1.x) — RunRecorder DB-backed.
//
// Pont entre la boucle (loop.ts, qui ne connaît que l'interface RunRecorder) et
// le store SQLite (store.ts). Module séparé pour éviter tout cycle d'import :
// loop.ts n'importe QUE des types de store.ts ; ce module importe les deux au
// runtime. La persistance est best-effort (loop.ts protège chaque appel par
// try/catch) — un échec DB ne casse jamais la boucle.

import type { RunRecorder } from "./loop.ts";
import { appendEvent, getRun, updateRun } from "./store.ts";
import { bindRunToolResults } from "./tool_result_store.ts";
import { pushTrigger } from "../push/triggers.ts";
import { notifyInfo } from "../telegram/notify.ts";

/** Recorder qui persiste events/pause/fin du run `runId` en DB. */
export function dbRecorder(runId: string): RunRecorder {
  const run = getRun(runId);
  if (!run) throw new Error("Run introuvable pour le recorder");
  return {
    run_id: runId,
    results: bindRunToolResults(run.id, run.user_id, run.conversation_id),
    onEvent(e) {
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
    onPause(p) {
      updateRun(runId, {
        status: "needs_confirm",
        messages: p.messages,
        pending: p.pending,
        confirm_id: p.confirm_id,
        pending_tool_id: p.pending_tool_id,
        iterations: p.iterations,
        tool_calls: p.tool_calls,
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
        finished_at: new Date().toISOString(),
      });
    },
    // Spec 007 — palier + motif sur le run (badge cockpit) ; notifications
    // best-effort : push dès `constrained` (tag `guard-<run_id>`, dédupliqué
    // 60 s par la spec 003), push + Telegram à `stopped`.
    onGuard(g) {
      updateRun(runId, { guard_level: g.level, guard_reason: g.reason });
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
