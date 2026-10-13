// Spec 007 — réglages du garde-fou (`guard.*`), lus via getSetting à chaque
// battement, parse strict (patron agentic/cost.ts:95-100) : valeur absente ou
// invalide → défaut. `guard.enabled` est ON par défaut mais l'échelle est
// plafonnée à `constrained` tant que `guard.hard_stop` (OFF) n'est pas opté.

import { getSetting, setSetting } from "../db.ts";
import type { GuardThresholds } from "./run_guard.ts";

export interface GuardSettings extends GuardThresholds {
  /** Cap $ d'une mission moteur (Σ runs agentiques) ; 0 = désactivé. */
  engine_max_usd_per_mission: number;
  /** Cap $ d'un job (transitions RUNNING × estimation) ; 0 = désactivé. */
  job_max_usd: number;
}

export const GUARD_DEFAULTS: Readonly<GuardSettings> = Object.freeze({
  enabled: true,
  hard_stop: false,
  repeated_calls: 3,
  error_streak: 4,
  no_progress_beats: 2,
  token_velocity_per_min: 0,
  run_cost_soft_ratio: 0.75,
  daily_budget_soft_ratio: 0.8,
  grace_iterations: 2,
  engine_max_usd_per_mission: 6,
  job_max_usd: 0.5,
});

const SETTING_KEYS: Readonly<Record<keyof GuardSettings, string>> = Object.freeze({
  enabled: "guard.enabled",
  hard_stop: "guard.hard_stop",
  repeated_calls: "guard.repeated_calls",
  error_streak: "guard.error_streak",
  no_progress_beats: "guard.no_progress_beats",
  token_velocity_per_min: "guard.token_velocity_per_min",
  run_cost_soft_ratio: "guard.run_cost_soft_ratio",
  daily_budget_soft_ratio: "guard.daily_budget_soft_ratio",
  grace_iterations: "guard.grace_iterations",
  engine_max_usd_per_mission: "guard.engine.max_usd_per_mission",
  job_max_usd: "guard.job.max_usd",
});

type Bounds = { kind: "bool" } | { kind: "int"; min: number; max: number } | { kind: "num"; min: number; max: number };

/** Bornes de validation (route et parse) : entiers 1-50, ratios 0,5-1, $ 0-100. */
const BOUNDS: Readonly<Record<keyof GuardSettings, Bounds>> = Object.freeze({
  enabled: { kind: "bool" },
  hard_stop: { kind: "bool" },
  repeated_calls: { kind: "int", min: 1, max: 50 },
  error_streak: { kind: "int", min: 1, max: 50 },
  no_progress_beats: { kind: "int", min: 1, max: 50 },
  // 0 = désactivé ; la vélocité se mesure en tokens/min, bien au-delà de 50.
  token_velocity_per_min: { kind: "int", min: 0, max: 1_000_000 },
  run_cost_soft_ratio: { kind: "num", min: 0.5, max: 1 },
  daily_budget_soft_ratio: { kind: "num", min: 0.5, max: 1 },
  grace_iterations: { kind: "int", min: 1, max: 50 },
  engine_max_usd_per_mission: { kind: "num", min: 0, max: 100 },
  job_max_usd: { kind: "num", min: 0, max: 100 },
});

function accepts(bounds: Bounds, value: unknown): value is boolean | number {
  if (bounds.kind === "bool") return typeof value === "boolean";
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (bounds.kind === "int" && !Number.isInteger(value)) return false;
  return value >= bounds.min && value <= bounds.max;
}

function parseStored(bounds: Bounds, raw: string): boolean | number | null {
  if (bounds.kind === "bool") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    return null;
  }
  if (bounds.kind === "int" && !/^-?\d+$/.test(raw.trim())) return null;
  const n = Number(raw);
  return accepts(bounds, n) ? n : null;
}

/** Réglages effectifs, défauts appliqués champ par champ sur toute valeur absente ou invalide. */
export function getGuardSettings(): GuardSettings {
  const out: Record<string, boolean | number> = {};
  for (const key of Object.keys(GUARD_DEFAULTS) as Array<keyof GuardSettings>) {
    const raw = getSetting(SETTING_KEYS[key]);
    const parsed = raw === null ? null : parseStored(BOUNDS[key], raw);
    out[key] = parsed ?? GUARD_DEFAULTS[key];
  }
  return out as unknown as GuardSettings;
}

export type GuardPatch = Partial<GuardSettings>;

/**
 * Valide le corps de `POST /api/settings/guard` : clés connues uniquement,
 * booléens pour enabled/hard_stop, bornes ci-dessus sinon. Message = le champ fautif.
 */
export function validateGuardPatch(body: unknown): { ok: true; patch: GuardPatch } | { ok: false; error: string } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "corps JSON objet requis" };
  }
  const patch: Record<string, boolean | number> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (!(key in BOUNDS)) return { ok: false, error: `champ inconnu : ${key}` };
    const bounds = BOUNDS[key as keyof GuardSettings];
    if (!accepts(bounds, value)) {
      const expected = bounds.kind === "bool"
        ? "booléen"
        : `${bounds.kind === "int" ? "entier" : "nombre"} entre ${bounds.min} et ${bounds.max}`;
      return { ok: false, error: `${key} : ${expected} attendu` };
    }
    patch[key] = value;
  }
  return { ok: true, patch: patch as GuardPatch };
}

/** Persiste un patch déjà validé et renvoie les réglages effectifs. */
export function applyGuardPatch(patch: GuardPatch): GuardSettings {
  for (const [key, value] of Object.entries(patch) as Array<[keyof GuardSettings, boolean | number]>) {
    setSetting(SETTING_KEYS[key], String(value));
  }
  return getGuardSettings();
}
