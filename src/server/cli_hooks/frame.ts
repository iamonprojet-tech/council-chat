// Spec 008 — validation structurelle d'une trame NDJSON du shim.
//
// Une trame reflète une sortie LLM/outil : UNTRUSTED. On vérifie la forme et
// les bornes (§Inputs), on normalise les champs communs documentés, et on ne
// garde du reste qu'une copie `raw` destinée au stockage redigé et tronqué.

import { HOOK_EVENTS } from "./settings.ts";

export const FRAME_MAX_BYTES = 256 * 1024;
export const TOOL_INPUT_MAX_BYTES = 64 * 1024;
export const STORED_PAYLOAD_MAX_BYTES = 8 * 1024;
export const SESSION_ID_MAX_CHARS = 128;
export const TOOL_NAME_MAX_CHARS = 128;
export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_MAX_CHARS = 256;
const PREVIEW_CHARS = 2048;

export const ACCEPTED_EVENTS: ReadonlySet<string> = new Set([...HOOK_EVENTS, "Status"]);

export interface HookPayload {
  /** `hook_event_name` validé (10 hooks) ou `Status` (statusLine). */
  event: string;
  sessionId: string | null;
  toolName: string | null;
  toolUseId: string | null;
  toolInput: unknown;
  /** Payload complet tel que reçu (pour le stockage redigé/tronqué et la machine d'état). */
  raw: Record<string, unknown>;
}

export interface ParsedFrame {
  ok: true;
  runId: string;
  token: string;
  hook: HookPayload;
}

export interface RejectedFrame {
  ok: false;
  error: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function optionalBounded(raw: Record<string, unknown>, key: string, max: number): { ok: true; value: string | null } | { ok: false } {
  const v = raw[key];
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v !== "string" || v.length > max) return { ok: false };
  return { ok: true, value: v };
}

/** Parse et valide une ligne NDJSON. Jamais d'exception : rejet motivé. */
export function parseFrame(line: string): ParsedFrame | RejectedFrame {
  if (Buffer.byteLength(line, "utf8") > FRAME_MAX_BYTES) {
    return { ok: false, error: `trame > ${FRAME_MAX_BYTES / 1024} Kio (256 Kio max)` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, error: "JSON invalide" };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: "trame non-objet" };
  if (parsed.v !== 1) return { ok: false, error: "version v ≠ 1" };
  const runId = parsed.run_id;
  if (typeof runId !== "string" || !RUN_ID_PATTERN.test(runId)) return { ok: false, error: "run_id mal formé" };
  const token = parsed.token;
  if (typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX_CHARS) {
    return { ok: false, error: "token mal formé" };
  }
  const hook = parsed.hook;
  if (!isPlainObject(hook)) return { ok: false, error: "hook absent ou non-objet" };
  const event = hook.hook_event_name;
  if (typeof event !== "string" || !ACCEPTED_EVENTS.has(event)) {
    return { ok: false, error: "hook_event_name inconnu" };
  }
  const session = optionalBounded(hook, "session_id", SESSION_ID_MAX_CHARS);
  if (!session.ok) return { ok: false, error: "session_id invalide (string ≤ 128)" };
  const tool = optionalBounded(hook, "tool_name", TOOL_NAME_MAX_CHARS);
  if (!tool.ok) return { ok: false, error: "tool_name invalide (string ≤ 128)" };
  if (hook.tool_input !== undefined) {
    let serialized: string;
    try {
      serialized = JSON.stringify(hook.tool_input) ?? "";
    } catch {
      return { ok: false, error: "tool_input non sérialisable" };
    }
    if (Buffer.byteLength(serialized, "utf8") > TOOL_INPUT_MAX_BYTES) {
      return { ok: false, error: "tool_input > 64 Kio" };
    }
  }
  const toolUseId = typeof hook.tool_use_id === "string" && hook.tool_use_id.length <= TOOL_NAME_MAX_CHARS
    ? hook.tool_use_id
    : null;
  return {
    ok: true,
    runId,
    token,
    hook: {
      event,
      sessionId: session.value,
      toolName: tool.value,
      toolUseId,
      toolInput: hook.tool_input,
      raw: hook,
    },
  };
}

/**
 * Sérialise un payload (déjà redigé par l'appelant) sous 8 Kio : `tool_input`
 * trop long → aperçu tronqué ; toujours trop long → squelette `{ hook_event_name, truncated }`.
 */
export function clampStoredPayload(payload: Record<string, unknown>): string {
  const full = JSON.stringify(payload);
  if (Buffer.byteLength(full, "utf8") <= STORED_PAYLOAD_MAX_BYTES) return full;
  if (payload.tool_input !== undefined) {
    let preview = "";
    try {
      preview = (JSON.stringify(payload.tool_input) ?? "").slice(0, PREVIEW_CHARS);
    } catch {
      preview = "[non sérialisable]";
    }
    const reduced = JSON.stringify({ ...payload, tool_input: { _truncated: true, preview } });
    if (Buffer.byteLength(reduced, "utf8") <= STORED_PAYLOAD_MAX_BYTES) return reduced;
  }
  return JSON.stringify({ hook_event_name: payload.hook_event_name ?? null, truncated: true });
}
