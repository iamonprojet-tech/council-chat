// Spec 009 — Couche fichiers : `dataPath("skills")/<nom>/SKILL.md` (+ `references/*.md`).
//
// Hors dépôt (data_root.ts), donc hors indexation memory_v2 : aucune double
// injection. Rien n'est jamais supprimé ici ; `archived` garde le dossier.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { dataPath } from "../data_root.ts";
import { NAME_RE, type SkillReferenceInput } from "./validate.ts";

export const SKILL_FILE = "SKILL.md";
export const REFERENCES_DIR = "references";

export function skillsRoot(): string {
  return dataPath("skills");
}

export interface SkillDirSnapshot {
  name: string;
  raw: string;
  references: SkillReferenceInput[];
}

/** Dossiers contenant un SKILL.md, triés. Un dossier sans SKILL.md est ignoré. */
export function listSkillDirs(): string[] {
  const root = skillsRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, SKILL_FILE)))
    .map((e) => e.name)
    .sort();
}

export function readSkillDir(name: string): SkillDirSnapshot | null {
  const dir = join(skillsRoot(), name);
  const file = join(dir, SKILL_FILE);
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, "utf8");
  const references: SkillReferenceInput[] = [];
  const refDir = join(dir, REFERENCES_DIR);
  if (existsSync(refDir) && statSync(refDir).isDirectory()) {
    for (const entry of readdirSync(refDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      references.push({ path: entry.name, bytes: statSync(join(refDir, entry.name)).size });
    }
    references.sort((a, b) => a.path.localeCompare(b.path));
  }
  return { name, raw, references };
}

export function skillDirExists(name: string): boolean {
  return existsSync(join(skillsRoot(), name, SKILL_FILE));
}

/** Écrit SKILL.md. Défense en profondeur : refuse tout nom hors regex (pas de traversée). */
export function writeSkillFile(name: string, content: string): void {
  if (!NAME_RE.test(name) || name.includes("..")) throw new Error(`nom de skill invalide : ${name}`);
  const dir = join(skillsRoot(), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, SKILL_FILE), content, "utf8");
}
