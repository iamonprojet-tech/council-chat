import type { AskRequest, ChatTurn } from "../connectors/types.ts";

export interface ContextWindowOptions {
  maxChars?: number;
  maxTurns?: number;
  anchorChars?: number;
}

export interface CompactedHistory {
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
const TRUNCATION_MARKER = "\n\n[… contenu tronqué par le Context OS …]\n\n";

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

export function contextWindowDefaults(): Required<ContextWindowOptions> {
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

function cleanTurn(turn: ChatTurn): ChatTurn | null {
  const content = turn.content.trim();
  if (!content) return null;
  return { ...turn, content };
}

function turnSize(turn: ChatTurn): number {
  return turn.content.length + turn.name.length + 24;
}

function compactLongContent(content: string, maxChars: number): string {
  const safeMax = Math.max(128, maxChars);
  if (content.length <= safeMax) return content;
  if (safeMax <= TRUNCATION_MARKER.length + 96) {
    return `${content.slice(0, safeMax - 1)}…`;
  }
  const payloadBudget = safeMax - TRUNCATION_MARKER.length;
  const head = Math.max(64, Math.floor(payloadBudget * 0.62));
  const tail = Math.max(32, payloadBudget - head);
  return `${content.slice(0, head)}${TRUNCATION_MARKER}${content.slice(-tail)}`;
}

function initialObjectiveIndex(history: readonly ChatTurn[]): number {
  return history.findIndex((turn) => turn.role === "user");
}

function anchorPrefix(omittedTurns: number): string {
  return (
    `[Rappel automatique — ${omittedTurns} tour(s) ancien(s) ne sont pas injectés. ` +
    `Les décisions durables doivent provenir de la mémoire projet.]\n\n`
  );
}

/**
 * Construit une fenêtre de conversation déterministe pour les CLI abonnement.
 *
 * Les tours les plus récents sont prioritaires. Lorsque des tours anciens sont
 * omis, le tout premier objectif utilisateur est conservé sous forme d'ancre.
 * Les messages originaux restent en base : cette fonction ne modifie que le
 * contexte envoyé lors de l'appel courant.
 */
export function compactHistory(
  rawHistory: readonly ChatTurn[],
  options: ContextWindowOptions = {},
): CompactedHistory {
  const defaults = contextWindowDefaults();
  const maxChars = Math.max(
    MIN_MAX_CHARS,
    Math.min(MAX_MAX_CHARS, options.maxChars ?? defaults.maxChars),
  );
  const maxTurns = Math.max(
    MIN_MAX_TURNS,
    Math.min(MAX_MAX_TURNS, options.maxTurns ?? defaults.maxTurns),
  );
  const anchorChars = Math.max(256, Math.min(8_000, options.anchorChars ?? defaults.anchorChars));

  const history = rawHistory
    .map(cleanTurn)
    .filter((turn): turn is ChatTurn => turn !== null);

  if (history.length === 0) {
    return { history: [], omittedTurns: 0, includedChars: 0, maxChars, maxTurns };
  }

  const selected: Array<{ index: number; turn: ChatTurn }> = [];
  let includedChars = 0;

  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (selected.length >= maxTurns) break;
    const original = history[index]!;
    const remaining = Math.max(128, maxChars - includedChars - original.name.length - 24);
    const turn = {
      ...original,
      content: compactLongContent(original.content, remaining),
    };
    const size = turnSize(turn);

    if (selected.length > 0 && includedChars + size > maxChars) break;
    selected.push({ index, turn });
    includedChars += size;
    if (includedChars >= maxChars) break;
  }

  selected.reverse();
  const objectiveIndex = initialObjectiveIndex(history);
  const objectiveSelected = objectiveIndex < 0 || selected.some((entry) => entry.index === objectiveIndex);

  if (!objectiveSelected && objectiveIndex >= 0) {
    while (selected.length >= maxTurns && selected.length > 1) {
      const removed = selected.shift();
      if (removed) includedChars -= turnSize(removed.turn);
    }

    const anchorBodyBudget = Math.min(anchorChars, Math.max(256, Math.floor(maxChars * 0.25)));
    let omittedTurns = history.length - selected.length;
    let anchor: ChatTurn = {
      role: "user",
      name: "Objectif initial (Context OS)",
      content:
        anchorPrefix(omittedTurns) +
        compactLongContent(history[objectiveIndex]!.content, anchorBodyBudget),
    };
    let anchorSize = turnSize(anchor);

    while (selected.length > 1 && includedChars + anchorSize > maxChars) {
      const removed = selected.shift();
      if (removed) includedChars -= turnSize(removed.turn);
      omittedTurns = history.length - selected.length;
      anchor = {
        ...anchor,
        content:
          anchorPrefix(omittedTurns) +
          compactLongContent(history[objectiveIndex]!.content, anchorBodyBudget),
      };
      anchorSize = turnSize(anchor);
    }

    if (selected.length === 1 && includedChars + anchorSize > maxChars) {
      const only = selected[0]!;
      const available = Math.max(
        128,
        maxChars - anchorSize - only.turn.name.length - 24,
      );
      includedChars -= turnSize(only.turn);
      only.turn = {
        ...only.turn,
        content: compactLongContent(only.turn.content, available),
      };
      includedChars += turnSize(only.turn);
    }

    selected.unshift({ index: objectiveIndex, turn: anchor });
    includedChars += anchorSize;
  }

  const retainedOriginalIndices = new Set(
    selected
      .filter((entry) => entry.turn.name !== "Objectif initial (Context OS)")
      .map((entry) => entry.index),
  );
  const omittedTurns = Math.max(0, history.length - retainedOriginalIndices.size);

  return {
    history: selected.map((entry) => entry.turn),
    omittedTurns,
    includedChars,
    maxChars,
    maxTurns,
  };
}

export function compactAskRequest(
  request: AskRequest,
  options: ContextWindowOptions = {},
): AskRequest {
  const result = compactHistory(request.history, options);
  return { ...request, history: result.history };
}
