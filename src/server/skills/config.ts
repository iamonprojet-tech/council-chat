// Spec 009 — Gates de la bibliothèque de skills (table `settings`, patron engine/config.ts).
//
//   skills.enabled              défaut OFF : injection automatique dans les prompts.
//                               Lecture et gestion (routes, UI, outils list/view)
//                               restent disponibles quand OFF.
//   skills.agent_write.enabled  défaut OFF : outils gateway skills.create / skills.edit.
//   skills.auto_archive.enabled défaut OFF : stale → archived par la télémétrie.
//   skills.stale_after_days     défaut 30 (1-365).
//   skills.archive_after_days   défaut 90 (1-365).
//   skills.bundled.enabled      défaut ON : au démarrage, copie la bibliothèque fournie
//                               avec boby (src/server/skills/library/) dans data/skills ; chaque
//                               skill y naît `draft`, rien n'est injecté avant activation.
//
// Override env BOBY_SKILLS_ENABLED=0|1 (tests, opérations urgentes), comme
// BOBY_MEMORY_V2_ENABLED pour memory_v2/settings.ts.

import { getSetting, setSetting } from "../db.ts";
import { readBoolSetting } from "../settings.ts";

export const SKILLS_SETTING_KEYS = {
  enabled: "skills.enabled",
  agentWrite: "skills.agent_write.enabled",
  autoArchive: "skills.auto_archive.enabled",
  staleAfterDays: "skills.stale_after_days",
  archiveAfterDays: "skills.archive_after_days",
  bundled: "skills.bundled.enabled",
} as const;

export const DEFAULT_STALE_AFTER_DAYS = 30;
export const DEFAULT_ARCHIVE_AFTER_DAYS = 90;

export function isSkillsEnabled(): boolean {
  if (process.env.BOBY_SKILLS_ENABLED === "0") return false;
  if (process.env.BOBY_SKILLS_ENABLED === "1") return true;
  return readBoolSetting(getSetting(SKILLS_SETTING_KEYS.enabled));
}

export function isSkillsAgentWriteEnabled(): boolean {
  return readBoolSetting(getSetting(SKILLS_SETTING_KEYS.agentWrite));
}

export function isSkillsAutoArchiveEnabled(): boolean {
  return readBoolSetting(getSetting(SKILLS_SETTING_KEYS.autoArchive));
}

/** Défaut ON (absence de valeur) ; override env BOBY_SKILLS_BUNDLED=0|1. Lu au démarrage. */
export function isSkillsBundledEnabled(): boolean {
  if (process.env.BOBY_SKILLS_BUNDLED === "0") return false;
  if (process.env.BOBY_SKILLS_BUNDLED === "1") return true;
  const raw = getSetting(SKILLS_SETTING_KEYS.bundled);
  return raw === null ? true : readBoolSetting(raw);
}

function readDays(key: string, fallback: number): number {
  const raw = getSetting(key);
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : fallback;
}

export function skillsStaleAfterDays(): number {
  return readDays(SKILLS_SETTING_KEYS.staleAfterDays, DEFAULT_STALE_AFTER_DAYS);
}

export function skillsArchiveAfterDays(): number {
  return readDays(SKILLS_SETTING_KEYS.archiveAfterDays, DEFAULT_ARCHIVE_AFTER_DAYS);
}

export interface SkillsSettings {
  enabled: boolean;
  agent_write_enabled: boolean;
  auto_archive_enabled: boolean;
  stale_after_days: number;
  archive_after_days: number;
}

export function getSkillsSettings(): SkillsSettings {
  return {
    enabled: isSkillsEnabled(),
    agent_write_enabled: isSkillsAgentWriteEnabled(),
    auto_archive_enabled: isSkillsAutoArchiveEnabled(),
    stale_after_days: skillsStaleAfterDays(),
    archive_after_days: skillsArchiveAfterDays(),
  };
}

/** Validation stricte du corps de POST /api/skills/settings : booléens, jours 1-365. */
export function updateSkillsSettings(
  patch: unknown,
): { ok: true; settings: SkillsSettings; changed: string[] } | { ok: false; error: string } {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: "objet attendu" };
  const b = patch as Record<string, unknown>;
  const bools: Array<[string, string]> = [
    ["enabled", SKILLS_SETTING_KEYS.enabled],
    ["agent_write_enabled", SKILLS_SETTING_KEYS.agentWrite],
    ["auto_archive_enabled", SKILLS_SETTING_KEYS.autoArchive],
  ];
  const days: Array<[string, string]> = [
    ["stale_after_days", SKILLS_SETTING_KEYS.staleAfterDays],
    ["archive_after_days", SKILLS_SETTING_KEYS.archiveAfterDays],
  ];
  const writes: Array<[string, string]> = [];
  for (const [field, key] of bools) {
    if (b[field] === undefined) continue;
    if (typeof b[field] !== "boolean") return { ok: false, error: `${field} : booléen attendu` };
    writes.push([key, b[field] ? "true" : "false"]);
  }
  for (const [field, key] of days) {
    if (b[field] === undefined) continue;
    const n = b[field];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 365) {
      return { ok: false, error: `${field} : entier entre 1 et 365 attendu` };
    }
    writes.push([key, String(n)]);
  }
  if (writes.length === 0) return { ok: false, error: "aucun réglage reconnu" };
  for (const [key, value] of writes) setSetting(key, value);
  return { ok: true, settings: getSkillsSettings(), changed: writes.map(([key]) => key) };
}
