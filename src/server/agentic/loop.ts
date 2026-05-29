// P1 v1 (frontier) — Boucle agentique SELF-HEALING (plan→act→observe→correct).
//
// Différence fondamentale avec workflows/executor.ts (DAG figé, fail-fast) :
// ici le modèle voit le RÉSULTAT (succès OU erreur) de chaque outil et décide
// l'action suivante. Une erreur d'outil n'arrête PAS la boucle — elle est
// réinjectée comme contenu du message `tool`, et le modèle corrige (retry args,
// autre outil, ou abandon propre). C'est le pattern Devin/Cursor/Claude Code.
//
// Garde-fous (cf. docs/spec/P1_AGENTIC_LOOP.md §4) :
//   - ASI01 detect() AVANT exécution (high → bloqué, jamais exécuté).
//   - requires_confirm + !test_mode → PAUSE (Bibi reste autorisateur).
//   - cap itérations + cap total tool_calls + AbortSignal respecté.
//   - safety/ reste VERROUILLÉ : on ne fait que consommer detect().

import { detect as detectAsi01 } from "../safety/asi01_detector.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { createPendingConfirm } from "../mcp/gateway/human_confirm.ts";
import { dispatchTool, type DispatchCtx, type DispatchResult } from "../workflows/dispatch.ts";
import { buildToolSpecs, type ToolSpecBundle } from "./tool_specs.ts";
import type { ToolDriver } from "./driver.ts";
import { insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";

export type AgenticStatus =
  | "done"
  | "max_iterations"
  | "needs_confirm"
  | "aborted"
  | "error";

export interface AgenticToolEvent {
  iteration: number;
  fn_name: string;
  tool_id: string | null;
  args: Record<string, unknown>;
  ok: boolean;
  blocked_by_safety?: boolean;
  error?: string;
  result_preview?: string;
}

export interface AgenticResult {
  ok: boolean;
  status: AgenticStatus;
  final_text: string | null;
  iterations: number;
  tool_events: AgenticToolEvent[];
  needs_confirm?: { confirm_id: string; tool_id: string; reason: string };
  error?: string;
}

export type LoopDispatchFn = (
  tool_id: string,
  args: Record<string, unknown>,
  ctx: DispatchCtx,
) => Promise<DispatchResult>;

export interface RunAgenticLoopOptions {
  goal: string;
  user_id: string;
  conversation_id: string;
  driver: ToolDriver;
  maxIterations?: number;
  maxToolCalls?: number;
  toolCap?: number;
  test_mode?: boolean;
  signal?: AbortSignal;
  /** Injection test : dispatch (défaut dispatchTool) + specs (défaut registry). */
  dispatch?: LoopDispatchFn;
  toolSpecs?: ToolSpecBundle;
  /** Callback live : appelé à chaque event d'outil observé (progress UI). */
  onToolEvent?: (e: AgenticToolEvent) => void;
}

const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_MAX_TOOL_CALLS = 24;
const TOOL_RESULT_CHAR_CAP = 8000;

const SYSTEM_PROMPT =
  `Tu es l'exécuteur agentique de boby. Tu accomplis l'objectif de Bibi en ` +
  `APPELANT DES OUTILS (function-calling), pas en décrivant la procédure.\n\n` +
  `Boucle : appelle un outil → observe son résultat → décide l'action suivante.\n` +
  `- Passe TOUJOURS les arguments dans le champ \`args\` (objet clé/valeur).\n` +
  `- Si un outil renvoie une erreur, NE répète pas le même appel : corrige les ` +
  `arguments, essaie un autre outil, ou conclus que ce n'est pas faisable.\n` +
  `- N'invente pas d'outil hors de la liste fournie.\n` +
  `- Quand l'objectif est atteint (ou impossible), réponds en TEXTE FINAL ` +
  `concis en français, SANS appeler d'outil.`;

function previewResult(obs: DispatchResult): string {
  if (!obs.ok) return `error: ${(obs.error ?? "").slice(0, 160)}`;
  try {
    return JSON.stringify(obs.data).slice(0, 160);
  } catch {
    return "[non sérialisable]";
  }
}

/** Extrait les args : tolère { args: {...} } (schéma v1) OU un objet à plat. */
function extractArgs(rawArguments: string): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArguments || "{}");
  } catch (err) {
    return { ok: false, error: `arguments JSON invalides : ${(err as Error).message}` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "arguments doivent être un objet JSON" };
  }
  const obj = parsed as Record<string, unknown>;
  const inner = obj.args;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) {
    return { ok: true, args: inner as Record<string, unknown> };
  }
  // Modèle qui a mis les args à plat (sans wrapper `args`).
  return { ok: true, args: obj };
}

/**
 * Exécute la boucle agentique jusqu'à réponse finale, pause d'approbation,
 * abort, ou plafond d'itérations. Ne lève jamais sur une erreur d'outil
 * (self-healing) ; ne lève que sur erreur driver irrécupérable.
 */
export async function runAgenticLoop(opts: RunAgenticLoopOptions): Promise<AgenticResult> {
  const maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const maxToolCalls = opts.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
  const dispatch = opts.dispatch ?? dispatchTool;
  const bundle = opts.toolSpecs ?? buildToolSpecs(opts.toolCap);
  const ctx: DispatchCtx = {
    user_id: opts.user_id,
    conversation_id: opts.conversation_id,
  };

  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: opts.goal },
  ];
  const tool_events: AgenticToolEvent[] = [];
  const emitEvent = (e: AgenticToolEvent): void => {
    tool_events.push(e);
    try {
      opts.onToolEvent?.(e);
    } catch {
      /* le callback UI ne doit jamais casser la boucle */
    }
  };
  let totalToolCalls = 0;

  insertAuditEvent("agentic.start", "agentic", {
    user_id: opts.user_id,
    conversation_id: opts.conversation_id,
    goal: opts.goal.slice(0, 300),
    model: opts.driver.model,
    n_tools: bundle.specs.length,
    test_mode: opts.test_mode === true,
  });

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    if (opts.signal?.aborted) {
      return finalize("aborted", null, iteration - 1, tool_events, { error: "aborted by user" });
    }

    let resp;
    try {
      resp = await opts.driver.complete(messages, bundle.specs, opts.signal);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      insertAuditEvent("agentic.error", "agentic", { iteration, error: msg.slice(0, 300) });
      return finalize("error", null, iteration - 1, tool_events, { error: msg });
    }

    // Réponse finale : aucun appel d'outil.
    if (resp.tool_calls.length === 0) {
      insertAuditEvent("agentic.done", "agentic", {
        iterations: iteration,
        tool_calls: totalToolCalls,
        final_chars: resp.content.length,
      });
      return finalize("done", resp.content, iteration, tool_events);
    }

    // Le modèle veut appeler des outils → on persiste son message assistant
    // (avec les tool_calls bruts, pour que les messages role:"tool" suivants
    // référencent des tool_call_id valides).
    messages.push({
      role: "assistant",
      content: resp.content || "",
      tool_calls: resp.tool_calls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments },
      })),
    });

    for (const tc of resp.tool_calls) {
      if (opts.signal?.aborted) {
        return finalize("aborted", null, iteration, tool_events, { error: "aborted by user" });
      }
      if (totalToolCalls >= maxToolCalls) {
        // Cap atteint : on réinjecte l'info et on laisse le modèle conclure.
        messages.push(toolMsg(tc.id, { ok: false, error: "limite d'appels d'outils atteinte" }));
        continue;
      }
      totalToolCalls++;

      const tool_id = bundle.reverseMap.get(tc.name) ?? null;
      const argRes = extractArgs(tc.arguments);
      const args = argRes.ok ? argRes.args : {};

      // 0. tool_id inconnu (modèle a halluciné un nom) → erreur réinjectée.
      if (!tool_id) {
        const obs: DispatchResult = { ok: false, error: `outil inconnu : ${tc.name}` };
        messages.push(toolMsg(tc.id, obs));
        emitEvent({ iteration, fn_name: tc.name, tool_id: null, args, ok: false, error: obs.error });
        continue;
      }

      // 0bis. args non parsables → erreur réinjectée.
      if (!argRes.ok) {
        const obs: DispatchResult = { ok: false, error: argRes.error };
        messages.push(toolMsg(tc.id, obs));
        emitEvent({ iteration, fn_name: tc.name, tool_id, args: {}, ok: false, error: argRes.error });
        continue;
      }

      // 1. SAFETY ASI01 — defense-in-depth (identique à executor.ts).
      const safetyText = `${tool_id}\n${JSON.stringify(args)}`;
      const verdict = detectAsi01(safetyText);
      if (verdict.level === "high") {
        const reason = `BLOCKED BY SAFETY (ASI01) — hits: ${verdict.hits.map((h) => h.id).join(",")}`;
        const obs: DispatchResult = { ok: false, error: reason };
        messages.push(toolMsg(tc.id, obs));
        emitEvent({
          iteration, fn_name: tc.name, tool_id, args, ok: false, blocked_by_safety: true, error: reason,
        });
        insertAuditEvent("agentic.safety_blocked", "agentic", {
          iteration, tool_id, hits: verdict.hits.map((h) => h.id),
        });
        continue;
      }

      // 2. requires_confirm → PAUSE (Bibi autorisateur). test_mode bypasse.
      const entry = getEntry(tool_id);
      const requiresConfirm = entry?.requires_confirm === true;
      if (requiresConfirm && opts.test_mode !== true) {
        const pending = createPendingConfirm({
          user_id: opts.user_id,
          tool_id,
          args,
          risk_level: entry?.risk_level ?? "high",
          reason: `boucle agentique : appel ${tool_id} requiert confirmation`,
        });
        insertAuditEvent("agentic.needs_confirm", "agentic", {
          iteration, tool_id, confirm_id: pending.id,
        });
        emitEvent({ iteration, fn_name: tc.name, tool_id, args, ok: false, error: "needs_confirm" });
        return finalize("needs_confirm", null, iteration, tool_events, {
          needs_confirm: { confirm_id: pending.id, tool_id, reason: pending.reason },
        });
      }

      // 3. Dispatch réel (ou mock injecté) — self-healing : on observe le
      // résultat quel qu'il soit et on continue la boucle.
      let obs: DispatchResult;
      try {
        obs = await dispatch(tool_id, args, ctx);
      } catch (err) {
        obs = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      messages.push(toolMsg(tc.id, obs));
      emitEvent({
        iteration, fn_name: tc.name, tool_id, args,
        ok: obs.ok, error: obs.ok ? undefined : obs.error, result_preview: previewResult(obs),
      });
      insertAuditEvent("agentic.tool", "agentic", {
        iteration, tool_id, ok: obs.ok, error: obs.ok ? undefined : (obs.error ?? "").slice(0, 200),
      });
    }
  }

  // Plafond d'itérations atteint sans réponse finale.
  insertAuditEvent("agentic.max_iterations", "agentic", {
    iterations: maxIterations, tool_calls: totalToolCalls,
  });
  return finalize("max_iterations", null, maxIterations, tool_events);
}

function toolMsg(tool_call_id: string, obs: DispatchResult): Record<string, unknown> {
  let content: string;
  try {
    content = JSON.stringify(obs);
  } catch {
    content = JSON.stringify({ ok: obs.ok, error: obs.error ?? "résultat non sérialisable" });
  }
  return { role: "tool", tool_call_id, content: content.slice(0, TOOL_RESULT_CHAR_CAP) };
}

function finalize(
  status: AgenticStatus,
  final_text: string | null,
  iterations: number,
  tool_events: AgenticToolEvent[],
  extra?: { error?: string; needs_confirm?: AgenticResult["needs_confirm"] },
): AgenticResult {
  log("agentic", { status, iterations, tool_calls: tool_events.length });
  return {
    ok: status === "done",
    status,
    final_text,
    iterations,
    tool_events,
    needs_confirm: extra?.needs_confirm,
    error: extra?.error,
  };
}
