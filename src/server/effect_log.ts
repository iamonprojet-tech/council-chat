// Traçage des effets (plan v3, questions 15-16) : le moment où un appel d'outil
// part VRAIMENT — après toutes les gardes, juste avant l'appel sortant — et
// celui où il revient. Posé aux deux seuls points par lesquels passe tout effet :
// la passerelle (`callTool`, serveurs intégrés et MCP externes) et les
// intégrations directes (`invokeTool` : slack, telegram, pennylane).
// Sert à « Annuler » (possible tant que rien n'est parti) et à « résultat à
// vérifier » (un effet parti, jamais revenu, coupé par l'extinction).
// Toute lecture compte : elle peut transmettre des informations à l'extérieur.

import { db } from "./db.ts";

export interface EffectOwner {
  /** `engine:<mission>`, `workflow:<id>` ou la conversation du run. */
  conversation_id: string;
  /** Run agentique (origine construite par le serveur), s'il y en a un. */
  run_id?: string | null;
  tool: string;
}

/**
 * `start()` lève si la trace ne peut pas être écrite : appelé avant l'appel
 * sortant, il l'empêche (pas d'effet sans trace). `end()` ne lève jamais : un
 * effet déjà parti ne doit pas se changer en erreur ; sans trace de retour, il
 * restera « résultat à vérifier » au prochain démarrage.
 */
export function trackEffect(owner: EffectOwner): { start(): void; end(ok: boolean): void } {
  let id: number | null = null;
  return {
    start() {
      if (id !== null) return;
      id = Number(db.prepare(
        "INSERT INTO effect_dispatches (conversation_id, run_id, tool, started_at) VALUES (?,?,?,?)",
      ).run(owner.conversation_id, owner.run_id ?? null, owner.tool, new Date().toISOString()).lastInsertRowid);
    },
    end(ok) {
      if (id === null) return;
      try {
        db.prepare("UPDATE effect_dispatches SET finished_at=?, outcome=? WHERE id=? AND outcome IS NULL")
          .run(new Date().toISOString(), ok ? "ok" : "failed", id);
      } catch { /* reste « en cours » : coupé au prochain démarrage */ }
    },
  };
}

/** Au démarrage seulement : un effet parti et jamais revenu a été coupé par l'extinction. */
export function markEffectsCutAtBoot(): void {
  db.prepare("UPDATE effect_dispatches SET outcome='cut' WHERE outcome IS NULL").run();
}

export function hasCutEffect(conversation_id: string): boolean {
  return db.prepare("SELECT 1 FROM effect_dispatches WHERE conversation_id=? AND outcome='cut' LIMIT 1")
    .get(conversation_id) !== undefined;
}

/**
 * État d'une décision pour l'interface : « Annuler » n'est possible que si la
 * tâche est encore ouverte et qu'aucun effet n'est parti depuis la décision.
 */
export function decisionEffectState(
  owner: { conversation_id?: string; run_id?: string },
  decidedAt: string,
  open: boolean,
): { cancellable: boolean; effect_started_at: string | null } {
  const [column, value] = owner.run_id ? ["run_id", owner.run_id] : ["conversation_id", owner.conversation_id ?? ""];
  const row = db.prepare(
    `SELECT MIN(started_at) AS at FROM effect_dispatches WHERE ${column}=? AND started_at>=?`,
  ).get(value, decidedAt) as { at: string | null };
  return { cancellable: open && row.at === null, effect_started_at: row.at };
}
