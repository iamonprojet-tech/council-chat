// Spec 008 — télémétrie d'un run CLI.
//
//   - `result` du flux stream-json (déjà parsé par executor.ts / claude-cli.ts /
//     cli_driver.ts) : source de vérité du coût (`total_cost_usd`, estimation
//     client, doc headless) et du `session_id`. Types stricts : champ absent ou
//     mal typé → null, jamais une valeur inventée.
//   - payload statusLine (`--status`) : jauge de contexte LIVE. Nombres finis
//     ≥ 0, `context_window_size` > 0, sinon la trame vaut null (télémétrie pure :
//     aucune décision, pas d'audit).

const SESSION_ID_MAX_CHARS = 128;

export interface ClaudeResultUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
}

export interface ClaudeResult {
  sessionId: string | null;
  costUsd: number | null;
  isError: boolean | null;
  numTurns: number | null;
  durationMs: number | null;
  usage: ClaudeResultUsage | null;
}

export interface StatusTelemetry {
  usedTokens: number;
  windowSize: number;
  usedPct: number;
  costUsd: number | null;
  durationMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonNegative(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function nonNegativeInt(v: unknown): number | null {
  const n = nonNegative(v);
  return n !== null && Number.isInteger(n) ? n : null;
}

function sessionId(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= SESSION_ID_MAX_CHARS ? v : null;
}

/** Interprète un événement stream-json déjà parsé ; null si ce n'est pas un `result`. */
export function parseClaudeResultEvent(ev: unknown): ClaudeResult | null {
  if (!isPlainObject(ev) || ev.type !== "result") return null;
  const usageRaw = ev.usage;
  const usage: ClaudeResultUsage | null = isPlainObject(usageRaw)
    ? {
        inputTokens: nonNegativeInt(usageRaw.input_tokens),
        outputTokens: nonNegativeInt(usageRaw.output_tokens),
        cacheCreationInputTokens: nonNegativeInt(usageRaw.cache_creation_input_tokens),
        cacheReadInputTokens: nonNegativeInt(usageRaw.cache_read_input_tokens),
      }
    : null;
  return {
    sessionId: sessionId(ev.session_id),
    costUsd: nonNegative(ev.total_cost_usd),
    isError: typeof ev.is_error === "boolean" ? ev.is_error : null,
    numTurns: nonNegativeInt(ev.num_turns),
    durationMs: nonNegativeInt(ev.duration_ms),
    usage,
  };
}

/** Une ligne de stdout `claude --output-format stream-json|json` ; null si ce n'est pas un `result`. */
export function parseClaudeResultLine(line: string): ClaudeResult | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let ev: unknown;
  try {
    ev = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return parseClaudeResultEvent(ev);
}

/**
 * Texte final d'une sortie `claude --print --output-format json` (champ `result` du dernier
 * objet non vide), pour les consommateurs qui attendent le résumé lisible (stdout_tail du
 * runner). null si la sortie n'est pas un `result` portant un texte : l'appelant garde alors
 * la sortie brute.
 */
export function claudeResultText(stdout: string): string | null {
  const last = stdout.split("\n").map((l) => l.trim()).filter((l) => l.length > 0).at(-1);
  if (last === undefined || !last.startsWith("{")) return null;
  let ev: unknown;
  try {
    ev = JSON.parse(last);
  } catch {
    return null;
  }
  if (!isPlainObject(ev) || ev.type !== "result" || typeof ev.result !== "string") return null;
  return ev.result;
}

/** Payload d'une trame `Status` (statusLine). null si la jauge n'est pas exploitable. */
export function parseStatusPayload(hook: Record<string, unknown>): StatusTelemetry | null {
  const cw = hook.context_window;
  if (!isPlainObject(cw)) return null;
  const windowSize = nonNegative(cw.context_window_size);
  if (windowSize === null || windowSize <= 0) return null;
  let usedTokens: number | null = null;
  const current = cw.current_usage;
  if (isPlainObject(current)) {
    const parts = [current.input_tokens, current.cache_creation_input_tokens, current.cache_read_input_tokens]
      .map(nonNegative)
      .filter((n): n is number => n !== null);
    if (parts.length > 0) usedTokens = parts.reduce((a, b) => a + b, 0);
  }
  let usedPct = nonNegative(cw.used_percentage);
  if (usedTokens === null) {
    if (usedPct === null) return null;
    usedTokens = Math.round((usedPct / 100) * windowSize);
  }
  if (usedPct === null) usedPct = (usedTokens / windowSize) * 100;
  const cost = isPlainObject(hook.cost) ? hook.cost : {};
  return {
    usedTokens,
    windowSize,
    usedPct,
    costUsd: nonNegative(cost.total_cost_usd),
    durationMs: nonNegativeInt(cost.total_duration_ms),
    tokensIn: nonNegativeInt(cw.total_input_tokens),
    tokensOut: nonNegativeInt(cw.total_output_tokens),
  };
}
