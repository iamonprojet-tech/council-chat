// Empreinte des textes libres destinés à la chaîne d'audit (BOBY-AUDIT-0001/0002).
//
// La chaîne `audit_events` est append-only (triggers ABORT sur UPDATE/DELETE) et
// ancrée en WORM : tout ce qui y entre est IRRÉVERSIBLE. Un objectif de mission
// est un texte saisi par l'utilisateur — il peut contenir un secret, une donnée
// personnelle, un nom de client. Il n'a donc rien à y faire en clair.
//
// La traçabilité est conservée par une RÉFÉRENCE STRUCTURÉE : empreinte SHA-256
// + longueur. Deux événements portant la même empreinte parlent du même objectif ;
// l'objectif lui-même reste dans son stockage métier (table `engine_runs`,
// `mcp_confirms`, conversation), où il est lisible, modifiable et supprimable.
//
// `engine.evolve_self` appliquait déjà ce contrat ; ce module le généralise.
import { createHash } from "node:crypto";

export interface TextFingerprint {
  sha256: string;
  length: number;
}

/** Empreinte non réversible d'un texte libre. */
export function textFingerprint(text: string): TextFingerprint {
  return {
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    length: text.length,
  };
}

/** Champs d'audit décrivant un objectif de mission sans le divulguer. */
export function goalFingerprint(goal: string): { goal_sha256: string; goal_length: number } {
  const fp = textFingerprint(goal);
  return { goal_sha256: fp.sha256, goal_length: fp.length };
}

/** Champs d'audit décrivant un motif libre sans le divulguer. */
export function reasonFingerprint(reason: string): { reason_sha256: string; reason_length: number } {
  const fp = textFingerprint(reason);
  return { reason_sha256: fp.sha256, reason_length: fp.length };
}
