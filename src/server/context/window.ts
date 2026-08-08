import type { AskRequest, ChatTurn } from "../connectors/types.ts";

export interface ContextWindowPolicy {
  maxChars: number;
  maxTurns: number;
  anchorChars: number;
}

export interface ContextWindowResult {
  history: ChatTurn[];
  omittedTurns: number;
  includedChars: number;
  policy: ContextWindowPolicy;
}

const DEFAULT_MAX_CHARS = 48_000;
const DEFAULT_MAX_TURNS = 24;
const DEFAULT_ANCHOR_CHARS = 1_600;

function readBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function contextWindowPolicy(): ContextWindowPolicy {
  return {
    maxChars: readBoundedInt(
      process.env.BOBY_CONTEXT_MAX_CHARS,
      DEFAULT_MAX_CHARS,
      8_000,
      160_000,
    ),
    maxTurns: readBoundedInt(
      process.env.BOBY_CONTEXT_MAX_TURNS,
      DEFAULT_MAX_TURNS,
      4,
      80,
    ),
    anchorChars: readBoundedInt(
      process.env.BOBY_CONTEXT_ANCHOR_CHARS,
      DEFAULT_ANCHOR_CHARS,
      256,
      8_000,
    ),
  };
}

function turnChars(turn: ChatTurn): number {
  return turn.name.length + turn.content.length + 24;
}

function cleanHistory(history: readonly ChatTurn[]): ChatTurn[] {
  return history.flatMap((turn) => {
    const content = turn.content.trim();
    return content ? [{ ...turn, content }] : [];
  });
}

function cropMiddle(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit < 320) return text.slice(0, Math.max(1, limit));

  const marker = "\n\n[… contexte tronqué …]\n\n";
  const usable = Math.max(1, limit - marker.length);
  const head = Math.ceil(usable * 0.6);
  const tail = Math.max(1, usable - head);
  return `${text.slice(0, head)}${marker}${text.slice(-tail)}`;
}

function firstUserObjective(history: readonly ChatTurn[]): ChatTurn | null {
  return history.find((turn) => turn.role === "user") ?? null;
}

/**
 * Compile une fenêtre courte pour les appels aux modèles sans modifier
 * l'historique persistant. Les tours récents restent prioritaires ; lorsque le
 * début est omis, le premier objectif utilisateur est réinjecté comme ancre.
 */
export function compileContextWindow(
  rawHistory: readonly ChatTurn[],
  override: Partial<ContextWindowPolicy> = {},
): ContextWindowResult {
  const defaults = contextWindowPolicy();
  const policy: ContextWindowPolicy = {
    maxChars: Math.max(8_000, Math.min(160_000, override.maxChars ?? defaults.maxChars)),
    maxTurns: Math.max(4, Math.min(80, override.maxTurns ?? defaults.maxTurns)),
    anchorChars: Math.max(256, Math.min(8_000, override.anchorChars ?? defaults.anchorChars)),
  };
  const history = cleanHistory(rawHistory);

  if (history.length === 0) {
    return { history: [], omittedTurns: 0, includedChars: 0, policy };
  }

  const recent: ChatTurn[] = [];
  let includedChars = 0;

  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (recent.length >= policy.maxTurns) break;
    const source = history[index]!;
    const remaining = policy.maxChars - includedChars;
    if (remaining < 256 && recent.length > 0) break;

    const contentLimit = Math.max(128, remaining - source.name.length - 24);
    const candidate = { ...source, content: cropMiddle(source.content, contentLimit) };
    const size = turnChars(candidate);

    if (recent.length > 0 && includedChars + size > policy.maxChars) break;
    recent.push(candidate);
    includedChars += size;
    if (includedChars >= policy.maxChars) break;
  }

  recent.reverse();
  const omittedTurns = Math.max(0, history.length - recent.length);

  if (omittedTurns > 0) {
    const objective = firstUserObjective(history);
    const objectiveAlreadyPresent = objective
      ? recent.some(
          (turn) => turn.role === objective.role && turn.content === objective.content,
        )
      : true;

    if (objective && !objectiveAlreadyPresent) {
      const prefix =
        `[Ancre Context OS — ${omittedTurns} tour(s) ancien(s) restent archivés mais ` +
        `ne sont pas injectés. Les décisions durables viennent de la mémoire projet.]\n\n`;
      const anchor: ChatTurn = {
        role: "user",
        name: "Objectif initial",
        content: prefix + cropMiddle(objective.content, policy.anchorChars),
      };
      const anchorSize = turnChars(anchor);

      while (
        recent.length > 1 &&
        (recent.length >= policy.maxTurns || includedChars + anchorSize > policy.maxChars)
      ) {
        const removed = recent.shift();
        if (removed) includedChars -= turnChars(removed);
      }

      if (includedChars + anchorSize <= policy.maxChars) {
        recent.unshift(anchor);
        includedChars += anchorSize;
      }
    }
  }

  return { history: recent, omittedTurns, includedChars, policy };
}

export function withCompiledContext(
  request: AskRequest,
  override: Partial<ContextWindowPolicy> = {},
): AskRequest {
  const compiled = compileContextWindow(request.history, override);
  return { ...request, history: compiled.history };
}
