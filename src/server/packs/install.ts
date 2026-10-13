// Spec 019 PR 2 — installation d'un pack : chaque skill passe le scan de la spec 009
// AVANT toute écriture, puis est posée si absente et activée par ce geste humain.
// Idempotent. La désinstallation archive (jamais de suppression, spec 009) ce que
// le pack a activé et qui n'a pas été modifié depuis ; le reste est listé.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { listBundledSkills } from "../skills/bundled.ts";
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

export interface Conservee {
  name: string;
  raison: string;
}

const sha256 = (texte: string) => createHash("sha256").update(texte).digest("hex");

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
  const rec: Installation = { version: pack.version, installe_le: new Date().toISOString(), skills: {} };
  const activees: string[] = [];
  const conservees: Conservee[] = [];
  // Skill laissée telle quelle : son suivi antérieur est gardé pour la désinstallation.
  const garder = (name: string, raison: string) => {
    conservees.push({ name, raison });
    if (avant?.skills[name]) rec.skills[name] = avant.skills[name];
  };
  for (const v of valides) {
    let snap = readSkillDir(v.name);
    if (snap && sha256(snap.raw) !== v.contentSha256) {
      garder(v.name, "modifiée localement, non écrasée");
      continue;
    }
    if (!snap) {
      writeSkillFile(v.name, v.raw);
      snap = readSkillDir(v.name)!;
    }
    // Dossier local complet (références comprises) revalidé avant toute (ré)activation.
    const w = validateSkill(snap.raw, { dirName: v.name, references: snap.references });
    if (!w.ok) {
      garder(v.name, w.reason);
      continue;
    }
    upsertSkill(w.skill, { createdBy: "user", detail: `pack:${pack.id}` });
    const dejaPack = avant?.skills[v.name]?.activee === true;
    if (getSkill(v.name)?.status !== "active") {
      const r = activateSkill(v.name, { actor: "user" });
      if (!r.ok) {
        garder(v.name, r.error);
        continue;
      }
      activees.push(v.name);
    }
    rec.skills[v.name] = { sha: empreinteDossier(v.name)!, activee: dejaPack || activees.includes(v.name) };
  }
  setSetting(PREFIXE + pack.id, JSON.stringify(rec));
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
