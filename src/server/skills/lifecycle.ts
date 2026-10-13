// Spec 009 — Cycle de vie piloté par l'usage : active → stale → archived, sans
// suppression, sans timer. Balayage paresseux à chaque GET /api/skills et à
// chaque injection ; horloge injectable.
//
//   active → stale     : `last_used_at` (sinon `created_at`) plus vieux que
//                        skills.stale_after_days (défaut 30).
//   stale → archived   : SEULEMENT si skills.auto_archive.enabled est ON ET que le
//                        kill-switch global (isAutonomyHalted) est levé, après
//                        skills.archive_after_days (défaut 90).
//   pinned             : jamais touchée.
//   tout usage         : stale → active (store.recordSkill*).

import { isAutonomyHalted } from "../autonomy/halt.ts";
import { isSkillsAutoArchiveEnabled, skillsArchiveAfterDays, skillsStaleAfterDays } from "./config.ts";
import { listSkillRows } from "./schema.ts";
import { lifecycleTransition } from "./store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SweepResult {
  stale: string[];
  archived: string[];
}

function ageDays(reference: string, nowMs: number): number {
  const ts = Date.parse(reference);
  if (!Number.isFinite(ts)) return 0;
  return (nowMs - ts) / DAY_MS;
}

export function sweepSkillLifecycle(opts: { now?: Date; halted?: boolean } = {}): SweepResult {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const staleAfter = skillsStaleAfterDays();
  const archiveAfter = skillsArchiveAfterDays();
  const result: SweepResult = { stale: [], archived: [] };

  for (const s of listSkillRows("active")) {
    if (s.pinned) continue;
    if (ageDays(s.last_used_at ?? s.created_at, nowMs) > staleAfter) {
      lifecycleTransition(s.name, "stale", { now, reason: `inutilisée depuis plus de ${staleAfter} jours` });
      result.stale.push(s.name);
    }
  }

  if (!isSkillsAutoArchiveEnabled()) return result;
  const halted = opts.halted ?? isAutonomyHalted();
  if (halted) return result;
  for (const s of listSkillRows("stale")) {
    if (s.pinned) continue;
    if (ageDays(s.last_used_at ?? s.created_at, nowMs) > archiveAfter) {
      lifecycleTransition(s.name, "archived", { now, reason: `auto : inutilisée depuis plus de ${archiveAfter} jours` });
      result.archived.push(s.name);
    }
  }
  return result;
}
