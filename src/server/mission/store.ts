// Missions courtes gardées en base : une ligne par mission, la mission entière en JSON.
import { createHash } from "node:crypto";
import { readProject } from "../conversation_project.ts";
import { db } from "../db.ts";
import { emitIfToValidate } from "../live.ts";
import type { Mission, MissionState, MissionSummary } from "./types.ts";

db.exec("CREATE TABLE IF NOT EXISTS missions_courtes (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
db.exec("CREATE INDEX IF NOT EXISTS missions_courtes_conv ON missions_courtes (conversation_id, updated_at)");

// Empreinte du projet au moment où la mission est prête : « C'est bon » sait si le projet a changé depuis la relecture.
db.exec("CREATE TABLE IF NOT EXISTS missions_courtes_projet (id TEXT PRIMARY KEY, empreinte TEXT NOT NULL)");

export const empreinteDe = (files: ReadonlyMap<string, Buffer>): string =>
  createHash("sha256").update(JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, d]) => [p, createHash("sha256").update(d).digest("hex")]))).digest("hex");
export function gardeEmpreinte(id: string, empreinte: string): void { db.prepare("INSERT OR REPLACE INTO missions_courtes_projet (id, empreinte) VALUES (?, ?)").run(id, empreinte); }
export const empreinteGardee = (id: string): string | null => (db.prepare("SELECT empreinte FROM missions_courtes_projet WHERE id = ?").get(id) as { empreinte: string } | undefined)?.empreinte ?? null;

/** Le projet gardé a-t-il une page à montrer ? (lu sur le disque, jamais supposé) */
export function aUnePage(conversationId: string): boolean {
  try { return [...readProject(conversationId).keys()].some((p) => /\.html?$/i.test(p)); } catch { return false; }
}

/** Le projet gardé est-il vide ? (faux si on ne peut pas le lire : on ne devine pas) */
const projetVide = (conversationId: string): boolean => { try { return readProject(conversationId).size === 0; } catch { return false; } };

/** Refus en phrase humaine (la route répond 409 avec ce message). */
export class MissionRefused extends Error {}

export const RUNNING: readonly MissionState[] = ["planning", "building", "reviewing", "fixing"];
const RUNNING_SQL = RUNNING.map((s) => `'${s}'`).join(",");

export function getMission(id: string): Mission | null {
  const row = db.prepare("SELECT data FROM missions_courtes WHERE id = ?").get(id) as { data: string } | undefined;
  return row ? (JSON.parse(row.data) as Mission) : null;
}

/** La mission en cours de la discussion, s'il y en a une. */
export function activeMission(conversationId: string): Mission | null {
  const row = db.prepare(`SELECT data FROM missions_courtes WHERE conversation_id = ? AND state IN (${RUNNING_SQL}) LIMIT 1`).get(conversationId) as { data: string } | undefined;
  return row ? (JSON.parse(row.data) as Mission) : null;
}

/** Une mission plus récente existe-t-elle dans la même discussion ? (Le projet gardé est alors le sien.) */
export function aUnePlusRecente(m: Mission): boolean {
  return !!db.prepare("SELECT 1 FROM missions_courtes WHERE conversation_id = ? AND rowid > (SELECT rowid FROM missions_courtes WHERE id = ?) LIMIT 1").get(m.conversationId, m.id);
}

/** L'id de la mission la plus récente de la même discussion, si elle est plus récente que celle-ci. */
export const plusRecenteDe = (m: Mission): string | null =>
  (db.prepare("SELECT id FROM missions_courtes WHERE conversation_id = ? AND rowid > (SELECT rowid FROM missions_courtes WHERE id = ?) ORDER BY rowid DESC LIMIT 1").get(m.conversationId, m.id) as { id: string } | undefined)?.id ?? null;

/** Crée la mission ; refuse s'il y en a déjà une en cours, ou une prête qui attend la validation, dans la discussion (le verrou est ici). */
export function insertMission(m: Mission): void {
  if (activeMission(m.conversationId)) throw new MissionRefused("Un projet est déjà en cours dans cette discussion : attendez qu'il soit prêt, ou arrêtez-le.");
  // Seule la dernière mission de la discussion attend vraiment : une ancienne « prête » déjà remplacée ne bloque plus personne.
  if (db.prepare("SELECT 1 FROM missions_courtes a WHERE a.conversation_id = ? AND a.state = 'ready' AND NOT EXISTS (SELECT 1 FROM missions_courtes b WHERE b.conversation_id = a.conversation_id AND b.rowid > a.rowid) LIMIT 1").get(m.conversationId)) throw new MissionRefused("Le projet précédent attend votre validation : dites « C'est bon », ou demandez un changement.");
  db.prepare("INSERT INTO missions_courtes (id, conversation_id, state, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(m.id, m.conversationId, m.state, JSON.stringify(m), m.startedAt, m.updatedAt);
}

export function saveMission(m: Mission): void {
  const before = (db.prepare("SELECT state FROM missions_courtes WHERE id = ?").get(m.id) as { state: string } | undefined)?.state ?? null;
  db.prepare("UPDATE missions_courtes SET state = ?, data = ?, updated_at = ? WHERE id = ?").run(m.state, JSON.stringify(m), m.updatedAt, m.id);
  if (before !== m.state) emitIfToValidate(["ready"], before, m.state); // « À valider » se relit quand un projet devient prêt ou ne l'est plus
}

export function listMissions(limit = 30): MissionSummary[] {
  const rows = db.prepare("SELECT data FROM missions_courtes ORDER BY updated_at DESC, rowid DESC LIMIT ?").all(Math.max(1, Math.min(200, Math.floor(limit)))) as Array<{ data: string }>;
  return rows.map(({ data }) => {
    const m = JSON.parse(data) as Mission;
    return { id: m.id, conversationId: m.conversationId, title: m.title, state: m.state, step: m.step, live: m.live, hasPreview: m.hasPreview, updatedAt: m.updatedAt };
  });
}

/** Au démarrage : une mission « en cours » ne l'est plus. Renvoie le nombre de missions interrompues. */
export function reconcileMissionsAtBoot(): number {
  const rows = db.prepare(`SELECT data FROM missions_courtes WHERE state IN (${RUNNING_SQL})`).all() as Array<{ data: string }>;
  for (const { data } of rows) {
    const m = JSON.parse(data) as Mission;
    m.state = "interrupted";
    m.live = "Interrompu";
    m.error = projetVide(m.conversationId) ? "Boby s'est fermé pendant le travail. Rien n'avait encore été construit ; écrivez « continue » pour reprendre." : "Boby s'est fermé pendant le travail. Votre projet est gardé tel quel ; écrivez « continue » pour reprendre.";
    m.hasPreview = aUnePage(m.conversationId); // le projet gardé peut avoir une page même si le travail s'est arrêté
    m.updatedAt = new Date().toISOString();
    saveMission(m);
  }
  return rows.length;
}
