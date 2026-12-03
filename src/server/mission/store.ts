// Missions courtes gardées en base : une ligne par mission, la mission entière en JSON.
import { db } from "../db.ts";
import { emitIfToValidate } from "../live.ts";
import type { Mission, MissionState, MissionSummary } from "./types.ts";

db.exec("CREATE TABLE IF NOT EXISTS missions_courtes (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
db.exec("CREATE INDEX IF NOT EXISTS missions_courtes_conv ON missions_courtes (conversation_id, updated_at)");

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

/** Crée la mission ; refuse s'il y en a déjà une en cours dans la discussion (le verrou est ici). */
export function insertMission(m: Mission): void {
  if (activeMission(m.conversationId)) throw new MissionRefused("Un projet est déjà en cours dans cette discussion : attendez qu'il soit prêt, ou arrêtez-le.");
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
    m.error = "Boby s'est fermé pendant le travail. Votre projet est gardé tel quel ; écrivez « continue » pour reprendre.";
    m.updatedAt = new Date().toISOString();
    saveMission(m);
  }
  return rows.length;
}
