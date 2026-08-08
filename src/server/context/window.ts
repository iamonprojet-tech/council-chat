import type { AskRequest, ChatTurn } from "../connectors/types.ts";

export interface ContextWindowOptions {
  maxChars?: number;
  maxTurns?: number;
  anchorChars?: number;
}

export interface ContextWindowResult {
  history: ChatTurn[];
  omittedTurns: number;
  includedChars: number;
  maxChars: number;
  maxTurns: number;
}

const DEFAULT_MAX_CHARS = 48_000;
const DEFAULT_MAX_TURNS = 24;
const DEFAULT_ANCHOR_CHARS = 2_000;
const MIN_MAX_CHARS = 8_000;
const MAX_MAX_CHARS = 160_000;
const MIN_MAX_TURNS = 4;
const MAX_MAX_TURNS = 80;

function boundedInteger(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function defaultContextWindowOptions(): Required<ContextWindowOptions> {
  return {
    maxChars: boundedInteger(
      process.env.BOBY_CONTEXT_MAX_CHARS,
      DEFAULT_MAX_CHARS,
      MIN_MAX_CHARS,
      MAX_MAX_CHARS,
    ),
    maxTurns: boundedInteger(
      process.env.BOBY_CONTEXT_MAX_TURNS,
      DEFAULT_MAX_TURNS,
      MIN_MAX_TURNS,
      MAX_MAX_TURNS,
    ),
    anchorChars: boundedInteger(
      process.env.BOBY_CONTEXT_ANCHOR_CHARS,
      DEFAULT_ANCHOR_CHARS,
      256,
      8_000,
    ),
  };
}

function normalizeTurn(turn: ChatTurn): ChatTurn | null {
  const content = turn.content.trim();
  if (!content) return null;
  return { ...turn, content };
}

function turnSize(turn: ChatTurn): number {
  return turn.name.length + turn.content.length + 24;
}

function truncateMiddle(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  if (maxChars <= 160) return content.slice(0, Math.max(0, maxChars));

  const marker = "\n\n[… contenu tronqué par le Context OS …]\n\n";
  const usable = Math.max(64, maxChars - marker.length);
  const head = Math.ceil(usable * 0.62);
  const tail = Math.max(0, usable - head);
  return `${content.slice(0, head)}${marker}${content.slice(-tail)}`;
}

function firstUserTurn(history: readonly ChatTurn[]): ChatTurn | null {
  return history.find((turn) => turn.role === "user") ?? null;
}

/**
 * Construit la fenêtre de conversation envoyée aux fournisseurs.
 *
 * L'historique brut reste intégralement stocké en base. Seul le contexte de
 * l'appel courant est borné : les tours récents sont prioritaires et le premier
 * objectif utilisateur est conservé comme ancre lorsqu'il serait autrement
 * perdu. Les décisions durables restent fournies par les mémoires projet V1/V2.
 */
export function buildContextWindow(
  rawHistory: readonly ChatTurn[],
  options: ContextWindowOptions = {},
): ContextWindowResult {
  const defaults = defaultContextWindowOptions();
  const maxChars = Math.max(
    MIN_MAX_CHARS,
    Math.min(MAX_MAX_CHARS, options.maxChars ?? defaults.maxChars),
  );
  const maxTurns = Math.max(
    MIN_MAX_TURNS,
    Math.min(MAX_MAX_TURNS, options.maxTurns ?? defaults.maxTurns),
  );
  const anchorChars = Math.max(
    256,
    Math.min(8_000, options.anchorChars ?? defaults.anchorChars),
  );

  const normalized = rawHistory
    .map(normalizeTurn)
    .filter((turn): turn is ChatTurn => turn !== null);

  if (normalized.length === 0) {
    return { history: [], omittedTurns: 0, includedChars: 0, maxChars, maxTurns };
  }

  const selectedReverse: ChatTurn[] = [];
  let includedChars = 0;

  for (let index = normalized.length - 1; index >= 0; index -= 1) {
    if (selectedReverse.length >= maxTurns) break;

    const original = normalized[index]!;
    const overhead = original.name.length + 24;
    const remaining = maxChars - includedChars - overhead;
    if (remaining <= 0) break;

    const candidate: ChatTurn = {
      ...original,
      content: truncateMiddle(original.content, remaining),
    };
    const size = turnSize(candidate);

    if (selectedReverse.length > 0 && includedChars + size > maxChars) break;
    selectedReverse.push(candidate);
    includedChars += size;
    if (includedChars >= maxChars) break;
  }

  const history = selectedReverse.reverse();
  const omittedTurns = Math.max(0, normalized.length - history.length);

  if (omittedTurns > 0) {
    const objective = firstUserTurn(normalized);
    const objectiveAlreadyPresent = objective
      ? history.some(
          (turn) => turn.role === objective.role && turn.content === objective.content,
        )
      : true;

    if (objective && !objectiveAlreadyPresent) {
      const prefix =
        `[Rappel automatique : ${omittedTurns} ancien(s) tour(s) ne sont pas ` +
        `injectés. Les décisions permanentes proviennent de la mémoire projet.]\n\n`;
      const anchor: ChatTurn = {
        role: "user",
        name: "Objectif initial (Context OS)",
        content: `${prefix}${truncateMiddle(objective.content, anchorChars)}`,
      };
      const anchorSize = turnSize(anchor);

      while (
        history.length > 1 &&
        (history.length >= maxTurns || includedChars + anchorSize > maxChars)
      ) {
        const removed = history.shift();
        if (removed) includedChars -= turnSize(removed);
      }

      if (anchorSize <= maxChars) {
        history.unshift(anchor);
        includedChars += anchorSize;
      }
    }
  }

  return {
    history,
    omittedTurns,
    includedChars,
    maxChars,
    maxTurns,
  };
}

export function boundAskRequest(
  request: AskRequest,
  options: ContextWindowOptions = {},
): AskRequest {
  const window = buildContextWindow(request.history, options);
  return { ...request, history: window.history };
}
