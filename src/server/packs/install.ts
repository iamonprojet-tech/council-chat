// Spec 019 PR 2 — installation idempotente : chaque skill passe le scan de la spec 009 AVANT toute écriture,
// est posée si absente et activée par ce geste humain. La désinstallation archive (spec 009 : jamais de
// suppression) ce que le pack a activé et qui n'a pas bougé ; le reste est listé.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { BUNDLED_SHA_PREFIX, listBundledSkills } from "../skills/bundled.ts";
import { readSkillDir, REFERENCES_DIR, skillsRoot, writeSkillFile } from "../skills/fs.ts";
import { activateSkill, archiveSkill, getSkill, upsertSkill } from "../skills/store.ts";
import { validateSkill, type ValidatedSkill } from "../skills/validate.ts";
import type { Manifeste } from "./manifest.ts";

const PREFIXE = "packs.installed.";

/** Par skill : empreinte du dossier installé et activation faite par le pack (sinon déjà active). */
interface Installation {
  version: string;
  installe_le: string;
  skills: Record<string, { sha: string; activee: boolean }>;
}

export interface Conservee { name: string; raison: string }

/** Empreinte du dossier installé : SKILL.md et chaque référence (nom et contenu). */
function empreinteDossier(name: string): string | null {
  const snap = readSkillDir(name);
  if (!snap) return null;
  const h = createHash("sha256").update(snap.raw);
  for (const r of snap.references) h.update(`\0${r.path}\0`).update(readFileSync(join(skillsRoot(), name, REFERENCES_DIR, r.path)));
  return h.digest("hex");
}

export function lireInstallation(id: string): Installation | null {
  const raw = getSetting(PREFIXE + id);
  return raw ? (JSON.parse(raw) as Installation) : null;
}

export function installerPack(
  pack: Manifeste,
  opts: { libraryRoot?: string } = {},
): { ok: true; activees: string[]; conservees: Conservee[] } | { ok: false; erreur: string } {
  const lib = listBundledSkills(opts.libraryRoot);
  const valides: ValidatedSkill[] = [];
  for (const name of pack.skills) {
    const b = lib.find((x) => x.name === name);
    const v = b ? validateSkill(readFileSync(b.file, "utf8"), { dirName: name }) : null;
    if (!v?.ok) return { ok: false, erreur: `skill ${name} refusée : ${v ? v.reason : "absente de la bibliothèque"}` };
    valides.push(v.skill);
  }
  const avant = lireInstallation(pack.id);
  // Suivi antérieur repris, et enregistré même après un échec en cours de route (attribution gardée).
  const rec: Installation = { version: pack.version, installe_le: new Date().toISOString(), skills: { ...avant?.skills } };
  const activees: string[] = [];
  const conservees: Conservee[] = [];
  try {
    for (const v of valides) {
      // La bibliothèque ne livre que SKILL.md (empreinte du dossier = celle du fichier) : tout écart, ou
      // un dossier présent sans SKILL.md, est une personnalisation, jamais écrasée.
      const local = empreinteDossier(v.name);
      if (local === null ? existsSync(join(skillsRoot(), v.name)) : local !== v.contentSha256) {
        conservees.push({ name: v.name, raison: "modifiée localement (fichier ou références), non écrasée" });
        continue;
      }
      if (local === null) {
        writeSkillFile(v.name, v.raw);
        setSetting(BUNDLED_SHA_PREFIX + v.name, v.contentSha256); // marqueur de installBundledSkills : mises à jour gardées
      }
      upsertSkill(v, { createdBy: "user", detail: `pack:${pack.id}` });
      if (getSkill(v.name)?.status !== "active") {
        const r = activateSkill(v.name, { actor: "user" });
        if (!r.ok) {
          conservees.push({ name: v.name, raison: r.error });
          continue;
        }
        activees.push(v.name);
      }
      rec.skills[v.name] = { sha: v.contentSha256, activee: avant?.skills[v.name]?.activee === true || activees.includes(v.name) };
    }
  } finally {
    setSetting(PREFIXE + pack.id, JSON.stringify(rec));
  }
  insertAuditEvent("pack.install", "user", { id: pack.id, version: pack.version, activees, conservees });
  return { ok: true, activees, conservees };
}

export function desinstallerPack(id: string): { ok: true; retirees: string[]; conservees: Conservee[] } | { ok: false; erreur: string } {
  const rec = lireInstallation(id);
  if (!rec) return { ok: false, erreur: "pack non installé" };
  const retirees: string[] = [];
  const conservees: Conservee[] = [];
  for (const [name, { sha, activee }] of Object.entries(rec.skills)) {
    const s = getSkill(name);
    if (!activee) conservees.push({ name, raison: "active avant le pack" });
    // Dossier sur disque, pas la base : un fichier édité n'est revu par la base qu'au prochain rescan.
    else if (!s || empreinteDossier(name) !== sha) conservees.push({ name, raison: "modifiée depuis l'installation" });
    else if (s.status === "archived") retirees.push(name);
    else {
      const r = archiveSkill(name, `pack ${id} désinstallé`, { actor: "user" });
      if (r.ok) retirees.push(name);
      else conservees.push({ name, raison: r.error });
    }
  }
  setSetting(PREFIXE + id, "");
  insertAuditEvent("pack.uninstall", "user", { id, retirees, conservees });
  return { ok: true, retirees, conservees };
}
