// Spec 009 (addendum) — Bibliothèque de skills fournie avec boby.
//
// Les skills embarquées vivent dans le dépôt sous `src/server/skills/library/<pack>/<nom>/SKILL.md`.
// Au démarrage (gate `skills.bundled.enabled`, défaut ON), chacune est COPIÉE dans
// `data/skills/<nom>/` : le fichier sous data reste la source canonique (spec 009) et
// le balayage `rescanSkills` qui suit la fait naître `draft`. Rien n'est injecté tant
// que Bibi ne l'a pas activée (et que `skills.enabled` est ON).
//
// Le fichier de Bibi gagne toujours :
//   - dossier absent, nom jamais vu          ⇒ copie (installée) ;
//   - dossier absent, nom déjà connu         ⇒ rien (Bibi l'a retiré, ou nom pris) ;
//   - fichier identique à la version fournie ⇒ rien ;
//   - fichier = dernière copie de boby, la version fournie a changé ⇒ mise à jour
//     (le rescan passe la skill en version +1, statut inchangé) ;
//   - fichier modifié localement             ⇒ rien, jamais écrasé.
// L'empreinte de la dernière copie est gardée dans `settings`
// (`skills.bundled.sha.<nom>`). Aucune suppression, aucun réseau.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { isSkillsBundledEnabled } from "./config.ts";
import { SKILL_FILE, skillDirExists, skillsRoot, writeSkillFile } from "./fs.ts";
import { getSkillRow } from "./schema.ts";

export const BUNDLED_SHA_PREFIX = "skills.bundled.sha.";

export function bundledLibraryRoot(): string {
  return fileURLToPath(new URL("./library/", import.meta.url));
}

export interface BundledSkill {
  name: string;
  pack: string;
  file: string;
}

/** Skills fournies, triées par pack puis nom. Un dossier sans SKILL.md est ignoré. */
export function listBundledSkills(root = bundledLibraryRoot()): BundledSkill[] {
  if (!existsSync(root)) return [];
  const out: BundledSkill[] = [];
  for (const pack of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    for (const dir of readdirSync(join(root, pack.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const file = join(root, pack.name, dir.name, SKILL_FILE);
      if (existsSync(file)) out.push({ name: dir.name, pack: pack.name, file });
    }
  }
  return out.sort((a, b) => a.pack.localeCompare(b.pack) || a.name.localeCompare(b.name));
}

export interface BundledInstallStats {
  installed: string[];
  updated: string[];
  unchanged: string[];
  /** Fichier local modifié, retiré par Bibi ou nom déjà pris : jamais touché. */
  kept: string[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Copie la bibliothèque fournie dans data/skills. `null` si la gate est OFF. */
export function installBundledSkills(opts: { root?: string } = {}): BundledInstallStats | null {
  if (!isSkillsBundledEnabled()) return null;
  const stats: BundledInstallStats = { installed: [], updated: [], unchanged: [], kept: [] };
  for (const b of listBundledSkills(opts.root)) {
    const content = readFileSync(b.file, "utf8");
    const sha = sha256(content);
    const key = `${BUNDLED_SHA_PREFIX}${b.name}`;
    const lastCopied = getSetting(key);

    if (!skillDirExists(b.name)) {
      if (lastCopied !== null || getSkillRow(b.name)) {
        stats.kept.push(b.name);
        continue;
      }
      writeSkillFile(b.name, content);
      setSetting(key, sha);
      stats.installed.push(b.name);
      continue;
    }

    const localSha = sha256(readFileSync(join(skillsRoot(), b.name, SKILL_FILE), "utf8"));
    if (localSha === sha) {
      if (lastCopied !== sha) setSetting(key, sha);
      stats.unchanged.push(b.name);
    } else if (lastCopied !== null && localSha === lastCopied) {
      writeSkillFile(b.name, content);
      setSetting(key, sha);
      stats.updated.push(b.name);
    } else {
      stats.kept.push(b.name);
    }
  }
  if (stats.installed.length > 0 || stats.updated.length > 0) {
    insertAuditEvent("skills.bundled_installed", "system", { installed: stats.installed, updated: stats.updated });
  }
  return stats;
}
