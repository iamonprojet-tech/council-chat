// Spec 008 — table de décision du pont hooks (§Mécanisme).
//
// Pure : toutes les lectures d'état (kill-switch, budget, détecteur ASI01) sont
// injectées, le serveur câble les vraies (autonomy/halt.ts, billing/budget.ts,
// safety/asi01_detector.ts — importé, jamais modifié). Tout payload de hook est
// UNTRUSTED : on ne l'interprète jamais, on le compare à des listes fermées.
//
// Contrat (enforce ON seulement, sinon toujours `{}`) :
//   halt                      → { continue:false, stopReason } (+ deny si PreToolUse)
//   budget quotidien atteint  → deny + continue:false
//   kind lecture seule + outil d'écriture → deny
//   ASI01 high                → deny « BLOCKED BY SAFETY (ASI01) — hits: … »
//   repeat_count ≥ loop_cap   → deny « boucle : N appels identiques »
//   sinon                     → {}
// Notification, PreCompact, PostCompact, SessionEnd et Status reçoivent toujours
// `{}` : le CLI ignore leur sortie.

import { detect as detectAsi01 } from "../safety/asi01_detector.ts";

export type CliRunKind = "executor" | "job" | "reviewer" | "council" | "chat" | "agentic" | "atelier";

export const CLI_RUN_KINDS: readonly CliRunKind[] = ["executor", "job", "reviewer", "council", "chat", "agentic", "atelier"];

/** Runs qui ne doivent produire que du texte : aucun outil à effet de bord. */
export const READ_ONLY_KINDS: ReadonlySet<CliRunKind> = new Set(["council", "chat", "reviewer"]);

/** Outils natifs à effet de bord (écriture, shell, réseau, sous-agents). */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Task",
]);

/** Frontières dont le CLI lit la sortie JSON (continue / permissionDecision). */
export const DECISION_EVENTS: ReadonlySet<string> = new Set([
  "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop",
]);

export interface PolicyInput {
  kind: CliRunKind;
  enforce: boolean;
  event: string;
  toolName: string | null;
  toolInput: unknown;
  /** Appels PreToolUse identiques consécutifs, celui-ci compris (1 = premier). */
  repeatCount: number;
  /** Plafond `cli_hooks.loop_cap` ; 0 = désactivé. */
  loopCap: number;
}

export interface PolicyDeps {
  isHalted: () => boolean;
  dailyCostUsd: () => number;
  dailyBudgetUsd: () => number;
  detect: (text: string) => { level: string; hits: Array<{ id: string }> };
}

export type PolicyVerdict = "allow" | "deny" | "stop";
export type PolicyAudit = "cli_hooks.halt_stop" | "cli_hooks.budget_stop" | "cli_hooks.deny";

export interface PolicyDecision {
  /** Objet JSON renvoyé au shim (doc hooks « JSON output »). */
  response: Record<string, unknown>;
  verdict: PolicyVerdict;
  reason: string | null;
  audit: PolicyAudit | null;
}

const ALLOW: PolicyDecision = { response: {}, verdict: "allow", reason: null, audit: null };

function denyOutput(reason: string): Record<string, unknown> {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

function stopDecision(event: string, reason: string, audit: PolicyAudit): PolicyDecision {
  const response: Record<string, unknown> = { continue: false, stopReason: reason };
  if (event === "PreToolUse") Object.assign(response, denyOutput(reason));
  return { response, verdict: "stop", reason, audit };
}

function denyDecision(reason: string): PolicyDecision {
  return { response: denyOutput(reason), verdict: "deny", reason, audit: "cli_hooks.deny" };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "[tool_input non sérialisable]";
  }
}

/** Décide la réponse à une frontière de hook. Ne lève jamais : un échec interne est fail-closed en enforce. */
export function decideHook(
  input: PolicyInput,
  deps: Partial<PolicyDeps> = {},
): PolicyDecision {
  if (!input.enforce) return ALLOW;
  if (!DECISION_EVENTS.has(input.event)) return ALLOW;
  try {
    const isHalted = deps.isHalted ?? (() => false);
    if (isHalted()) {
      return stopDecision(input.event, "kill-switch autonomy.halt", "cli_hooks.halt_stop");
    }
    const budget = (deps.dailyBudgetUsd ?? (() => 0))();
    if (budget > 0) {
      const cost = (deps.dailyCostUsd ?? (() => 0))();
      if (cost >= budget) {
        return stopDecision(
          input.event,
          `budget quotidien atteint ($${cost.toFixed(2)} / $${budget.toFixed(2)})`,
          "cli_hooks.budget_stop",
        );
      }
    }
    if (input.event !== "PreToolUse") return ALLOW;
    const toolName = input.toolName ?? "";
    if (READ_ONLY_KINDS.has(input.kind) && WRITE_TOOLS.has(toolName)) {
      return denyDecision(`outil ${toolName} interdit pour un run lecture seule (${input.kind})`);
    }
    const detect = deps.detect ?? detectAsi01;
    const verdict = detect(`${toolName}\n${safeStringify(input.toolInput)}`);
    if (verdict.level === "high") {
      return denyDecision(`BLOCKED BY SAFETY (ASI01) — hits: ${verdict.hits.map((h) => h.id).join(",")}`);
    }
    if (input.loopCap > 0 && input.repeatCount >= input.loopCap) {
      return denyDecision(`boucle : ${input.repeatCount} appels identiques consécutifs (plafond ${input.loopCap})`);
    }
    return ALLOW;
  } catch (error) {
    // Fail-closed : on ne sait pas évaluer → on refuse l'outil ; hors PreToolUse,
    // la seule sortie lue par le CLI est `continue`, donc on arrête le run.
    const reason = `policy indisponible (${error instanceof Error ? error.message : String(error)})`;
    if (input.event === "PreToolUse") return denyDecision(reason);
    return stopDecision(input.event, reason, "cli_hooks.deny");
  }
}
