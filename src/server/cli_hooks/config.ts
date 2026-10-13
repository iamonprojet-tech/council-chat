// Spec 008 — gates du pont hooks CLI → cockpit.
//
// Module neutre (lecture/écriture de settings, pas d'import fastify) pour que
// les sites de spawn (executor, runner, council, connecteur chat, driver
// agentique) puissent gater sans cycle. Calqué sur engine/config.ts.
//
//   cli_hooks.enabled  : défaut OFF → aucun `--settings` injecté, argv et env
//                        identiques à aujourd'hui.
//   cli_hooks.enforce  : défaut OFF → observabilité seule, jamais de refus.
//   cli_hooks.loop_cap : défaut 8 ; 0 = désactivé ; borné à 64.

import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { readBoolSetting } from "../settings.ts";

export const DEFAULT_LOOP_CAP = 8;
export const MAX_LOOP_CAP = 64;

export function isCliHooksEnabled(): boolean {
  return readBoolSetting(getSetting("cli_hooks.enabled"));
}

export function isCliHooksEnforce(): boolean {
  return readBoolSetting(getSetting("cli_hooks.enforce"));
}

/** Plafond d'appels identiques consécutifs avant refus (enforce ON). 0 = jamais. */
export function getCliHooksLoopCap(): number {
  const raw = getSetting("cli_hooks.loop_cap");
  if (raw === null) return DEFAULT_LOOP_CAP;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_LOOP_CAP) return DEFAULT_LOOP_CAP;
  return n;
}

export interface CliHooksSettingsPatch {
  enabled?: boolean;
  enforce?: boolean;
  loop_cap?: number;
}

export interface CliHooksSettings {
  enabled: boolean;
  enforce: boolean;
  loop_cap: number;
}

export function readCliHooksSettings(): CliHooksSettings {
  return { enabled: isCliHooksEnabled(), enforce: isCliHooksEnforce(), loop_cap: getCliHooksLoopCap() };
}

/**
 * Valide un patch de réglages (corps de `POST /api/cli-hooks/settings`).
 * Renvoie null si le corps est invalide (→ 400). Un corps vide est valide (no-op).
 */
export function parseCliHooksSettingsPatch(body: unknown): CliHooksSettingsPatch | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const out: CliHooksSettingsPatch = {};
  for (const key of Object.keys(b)) {
    if (key !== "enabled" && key !== "enforce" && key !== "loop_cap") return null;
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean") return null;
    out.enabled = b.enabled;
  }
  if (b.enforce !== undefined) {
    if (typeof b.enforce !== "boolean") return null;
    out.enforce = b.enforce;
  }
  if (b.loop_cap !== undefined) {
    if (
      typeof b.loop_cap !== "number" || !Number.isInteger(b.loop_cap) ||
      b.loop_cap < 0 || b.loop_cap > MAX_LOOP_CAP
    ) {
      return null;
    }
    out.loop_cap = b.loop_cap;
  }
  return out;
}

/** Applique un patch validé, audité (`cli_hooks.settings`, compteurs et drapeaux seuls). */
export function applyCliHooksSettings(patch: CliHooksSettingsPatch, actor = "user"): CliHooksSettings {
  if (patch.enabled !== undefined) setSetting("cli_hooks.enabled", patch.enabled ? "true" : "false");
  if (patch.enforce !== undefined) setSetting("cli_hooks.enforce", patch.enforce ? "true" : "false");
  if (patch.loop_cap !== undefined) setSetting("cli_hooks.loop_cap", String(patch.loop_cap));
  const current = readCliHooksSettings();
  insertAuditEvent("cli_hooks.settings", actor, {
    enabled: current.enabled,
    enforce: current.enforce,
    loop_cap: current.loop_cap,
  });
  return current;
}
