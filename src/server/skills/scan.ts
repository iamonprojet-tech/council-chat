// Spec 009 — Balayage de `data/skills/*/SKILL.md` (démarrage + POST /api/skills/rescan).
//
// Fichier nouveau ⇒ `draft` (created_by user) ; modifié ⇒ version +1, statut
// inchangé ; identique (sha256) ⇒ aucune écriture ; hors format ⇒ `invalid`.

import { createHash } from "node:crypto";

import { listSkillDirs, readSkillDir } from "./fs.ts";
import { markSkillInvalid, upsertSkill } from "./store.ts";
import { validateSkill } from "./validate.ts";

export interface RescanStats {
  scanned: number;
  created: number;
  updated: number;
  unchanged: number;
  invalid: number;
  names: string[];
}

export function rescanSkills(opts: { now?: Date } = {}): RescanStats {
  const stats: RescanStats = { scanned: 0, created: 0, updated: 0, unchanged: 0, invalid: 0, names: [] };
  for (const name of listSkillDirs()) {
    const snapshot = readSkillDir(name);
    if (!snapshot) continue;
    stats.scanned++;
    stats.names.push(name);
    const result = validateSkill(snapshot.raw, { dirName: name, references: snapshot.references });
    if (result.ok) {
      const { outcome } = upsertSkill(result.skill, { createdBy: "user" }, { now: opts.now });
      stats[outcome]++;
    } else {
      const sha = createHash("sha256").update(snapshot.raw).digest("hex");
      const { outcome } = markSkillInvalid(name, result.reason, sha, { now: opts.now });
      stats.invalid++;
      if (outcome === "unchanged") stats.unchanged++;
    }
  }
  return stats;
}
