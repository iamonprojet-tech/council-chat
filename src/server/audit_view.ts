// Projection publique du journal d'audit — ce que `/api/audit` a le droit de
// rendre, et rien d'autre.
//
// Défaut corrigé : la route rendait `listAuditEvents(200)` TEL QUEL, donc les
// `payload_json` bruts de 200 événements. Mesuré sur la base de production le
// 2026-08-22 : 209 clés de payload distinctes, dont `sessionId` (identifiant de
// session de terminal, 66 lignes), `ip` et `ua` (612 chacun), `path` et
// `repo_root` (chemins absolus), `username`, `chat_id`, `user_id`. Et 692
// événements portent dans leur colonne `actor` un sid d'authentification BRUT,
// écrit avant le correctif de hachage du 2026-08-22 01:12 — ineffaçables, la
// table étant append-only (triggers `no-update` et `no-delete`).
//
// La règle est donc une liste FERMÉE : un champ non listé ici n'est pas rendu.
// C'est volontairement un défaut restrictif — un nouveau type d'événement verra
// ses champs masqués tant que personne ne les aura autorisés explicitement, et
// le compteur `champs_masques` rend cette dégradation visible au lieu de muette.
//
// Ce que ça ne fait PAS : effacer quoi que ce soit. Les valeurs brutes restent
// en base ; on ferme la voie d'accès, on ne réécrit pas l'histoire.

import { redactDeep } from "./redact.ts";
import { auditSid, type AuditEvent } from "./db.ts";

/**
 * Champs de payload rendus tels quels. Uniquement des mesures, des verdicts et
 * des drapeaux : rien qui identifie une personne, une machine, un chemin, une
 * conversation ou une session, rien qui porte du texte saisi par l'utilisateur.
 */
export const CHAMPS_AUDIT_AUTORISES: ReadonlySet<string> = new Set([
  // verdicts et drapeaux
  "ok", "allow", "allowed", "blocked_by_safety", "created", "created_project",
  "dangerousAllowed", "decision", "enabled", "eval_mode", "flagged", "isolated",
  "killed", "locked", "pkce", "sanitized", "test_mode", "timedOut", "used_llm",
  "typosquat_blocked", "verdict", "risk", "risk_level", "severity", "status",
  "status_code", "signal", "mode", "strategy", "runner", "executor", "provider",
  "kind", "tier", "intent", "algo", "media_type",
  // `subkey_derivation` n'y figure PAS : il ne vaut qu'un événement sur 24 791 et
  // son nom contient « key ». Le test qui interdit tout nom sensible dans cette
  // liste est volontairement plus large que `MOTIF_CHAMP_SENSIBLE` — un quasi-faux
  // positif qui coûte un champ inutile est un bon échange.
  // compteurs et mesures
  "attempt", "backoff_ms", "breaks", "cols", "rows", "duration_ms", "durationMs",
  "errors", "exitCode", "failuresInWindow", "final_chars", "hashedOk", "hitCount",
  "hits", "identity_count", "indexed", "injection_hits", "iteration", "iterations",
  "latency_ms", "latencyMs", "leak_count", "n_steps", "n_tools", "onion_count",
  "prompt_chars", "query_len", "requires_confirm_count", "sanitizedLength",
  "scanned", "skipped_blocked", "skipped_secret", "skipped_too_large",
  "source_count", "step_count", "step_index", "steps", "stderrSize",
  "stderrTruncated", "stdoutSize", "stdoutTruncated", "text_len", "tokens_in",
  "tokens_out", "tool_calls", "topConfidence", "total", "unhashed",
  "warningsCount", "agree_count", "disagree_count", "auditor_count",
  "candidates_count", "participants_total", "assistant_messages",
  "audits_with_content", "ageDays", "maxAgeDays", "diffSize", "allowed_chats",
  // spec 008 — pont hooks CLI : frontière, compteurs de refus/boucle/trames, gates
  "event", "denied_count", "repeat_count", "rejected_frames", "enforce", "loop_cap",
  // coûts
  "call_usd", "cost_usd", "cost_estimate_usd", "costUsd", "cumulative_usd",
  // empreintes — déjà des condensats, pas des valeurs
  "hash", "args_hash", "query_sha256", "text_sha256",
]);

/**
 * Champs de texte libre : messages d'erreur et motifs de refus. Indispensables
 * pour comprendre un événement, mais ils peuvent charrier un chemin absolu ou
 * une valeur collée par erreur. Ils sont rendus, tronqués court.
 *
 * NOTE : depuis la revue croisée du 2026-08-22, le redactor s'applique à TOUTE
 * chaîne publiée, pas seulement à celles-ci — un champ autorisé comme `provider`
 * ou `decision` peut lui aussi recevoir un secret d'un émetteur distrait. Cette
 * liste ne distingue donc plus que la LONGUEUR tolérée.
 */
export const CHAMPS_AUDIT_REDIGES: ReadonlySet<string> = new Set(["error", "reason"]);

/**
 * Kinds dont le champ libre `reason` a transporté du contenu saisi par
 * l'utilisateur (objectif de mission recopié par `createPlanConfirm`).
 * `reason` y est masqué à la projection, y compris pour les événements
 * historiques que la chaîne append-only interdit de corriger.
 */
export const KINDS_REASON_CONTENU_UTILISATEUR = /^mcp\.tool\.confirm\./;

/** Longueur maximale d'un champ de texte libre. Au-delà, on tronque. */
export const LONGUEUR_MAX_CHAMP = 200;

/** Longueur maximale des autres chaînes : ce sont des énumérations, pas des récits. */
export const LONGUEUR_MAX_ENUM = 64;

/**
 * Pagination de `/api/audit`. Plafond volontairement bas : la route rendait 200
 * événements d'un coup, sans curseur ni borne. Un journal se parcourt, il ne se
 * déverse pas.
 */
export const AUDIT_LIMITE_DEFAUT = 25;
export const AUDIT_LIMITE_MAX = 50;

/**
 * Refus par le nom, qui l'emporte sur TOUTE autorisation. Filet de sécurité si
 * un champ sensible entrait un jour dans la liste autorisée par inadvertance.
 */
export const MOTIF_CHAMP_SENSIBLE =
  /sid|session|cookie|token|secret|password|passwd|authorization|bearer|credential|api_?key|private_?key/i;

/**
 * Noms qui déclenchent `MOTIF_CHAMP_SENSIBLE` alors qu'ils désignent une MESURE :
 * `tokens_in` / `tokens_out` comptent des jetons de modèle, `skipped_secret`
 * compte des fichiers écartés par l'heuristique de secrets. Aucun ne PORTE de
 * secret.
 *
 * L'exception est conditionnée à la valeur, pas au seul nom : elle ne vaut que si
 * la valeur est un NOMBRE. `tokens_in: 1200` passe ; `tokens_in: "sk-…"` reste
 * masqué. Un émetteur qui changerait un jour la nature du champ ne rouvrirait
 * donc rien.
 */
export const MESURES_MALGRE_LE_NOM: ReadonlySet<string> = new Set([
  "tokens_in",
  "tokens_out",
  "skipped_secret",
]);

/**
 * Liste FERMÉE des acteurs publiables tels quels — relevés sur la base de
 * production le 2026-08-22. Tout le reste est pseudonymisé : un acteur inconnu
 * peut porter une adresse, un nom de compte ou un identifiant externe, et une
 * règle qui n'écarte QUE ce qu'elle a prévu laisse passer ce qu'elle n'a pas vu.
 * Un service neuf verra son nom masqué jusqu'à ce qu'on l'inscrive ici : c'est le
 * sens de panne qu'on veut.
 */
export const ACTEURS_SERVICE: ReadonlySet<string> = new Set([
  "system", "user", "anon", "api", "eval", "smoke", "oauth", "engine", "agentic",
  "workflows", "classroom", "orchestrator", "brain-router", "deep-search",
  "mcp.gateway", "memory_v2_indexer",
]);

/**
 * Préfixes d'acteurs de la forme `service:identifiant`. Le préfixe reste lisible
 * — savoir que l'action vient de Telegram est l'intérêt du journal — et
 * l'identifiant est remplacé par son empreinte.
 */
export const PREFIXES_ACTEUR: ReadonlySet<string> = new Set([
  "telegram", "smoke", "claude-code",
]);

/** Un sid brut est un UUID v4 ; les autres acteurs sont des noms de service. */
const SID_BRUT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;



/**
 * Rend l'acteur publiable. Les 692 événements écrits avant le correctif de
 * hachage portent un sid d'authentification en clair : on rend l'empreinte que
 * `auditSid` aurait produite, donc corrélable avec les événements récents, mais
 * inutilisable pour s'authentifier. Un acteur qui n'est pas un sid — `system`,
 * `mcp.gateway`, `memory_v2_indexer`… — passe inchangé.
 */
export function pseudonymiserActeur(actor: string): string {
  if (ACTEURS_SERVICE.has(actor)) return actor;
  const separateur = actor.indexOf(":");
  if (separateur > 0) {
    const prefixe = actor.slice(0, separateur);
    if (PREFIXES_ACTEUR.has(prefixe)) {
      return `${prefixe}:${auditSid(actor.slice(separateur + 1))}`;
    }
  }
  // Inconnu — y compris les 692 sid bruts historiques, qui tombent ici.
  return auditSid(actor);
}

export interface EvenementAuditPublic {
  id: string;
  ts: string;
  kind: string;
  actor: string;
  payload: Record<string, string | number | boolean | null>;
  /** Nombre de champs du payload écartés. Rend la censure visible, pas muette. */
  champs_masques: number;
  prev_event_id: string | null;
}

/**
 * Vrai pour un champ dont le NOM est sensible mais dont la valeur est une mesure
 * numérique inventoriée. Voir `MESURES_MALGRE_LE_NOM`.
 */
function estMesureExemptee(cle: string, valeur: unknown): boolean {
  return MESURES_MALGRE_LE_NOM.has(cle) && typeof valeur === "number";
}

/** Vrai pour les seules valeurs qu'on accepte de rendre : jamais un objet ni un tableau. */
function estScalairePubliable(v: unknown): v is string | number | boolean | null {
  return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

/**
 * Projette un événement du journal vers sa forme publique. Toute la décision est
 * ici : la route n'a rien à filtrer et ne peut pas oublier de le faire.
 */
export function projeterEvenementAudit(e: AuditEvent): EvenementAuditPublic {
  const payload: Record<string, string | number | boolean | null> = {};
  let masques = 0;
  const reasonPorteContenuUtilisateur = KINDS_REASON_CONTENU_UTILISATEUR.test(e.kind);
  for (const [cle, valeur] of Object.entries(e.payload ?? {})) {
    if (MOTIF_CHAMP_SENSIBLE.test(cle) && !estMesureExemptee(cle, valeur)) {
      masques += 1;
      continue;
    }
    // BOBY-AUDIT-0002 : sur ces kinds, `reason` a porté l'objectif de mission en
    // clair. L'émetteur n'y met plus qu'une empreinte, mais la chaîne est
    // append-only : les événements DÉJÀ écrits contiennent encore le texte et
    // ne peuvent pas être réécrits. On les masque donc à la projection.
    if (cle === "reason" && reasonPorteContenuUtilisateur) {
      masques += 1;
      continue;
    }
    if (!estScalairePubliable(valeur)) {
      // Objet ou tableau : forme libre, contenu non inventoriable. Écarté.
      masques += 1;
      continue;
    }
    const libre = CHAMPS_AUDIT_REDIGES.has(cle);
    if (!libre && !CHAMPS_AUDIT_AUTORISES.has(cle)) {
      masques += 1;
      continue;
    }
    // Le redactor s'applique à TOUTE chaîne publiée. Un champ autorisé décrit une
    // énumération — `provider`, `decision`, `status` — mais rien n'empêche un
    // émetteur d'y déposer autre chose, et la liste fermée protège du champ
    // inattendu, pas de la valeur inattendue dans un champ attendu.
    payload[cle] =
      typeof valeur === "string"
        ? redactDeep(valeur).slice(0, libre ? LONGUEUR_MAX_CHAMP : LONGUEUR_MAX_ENUM)
        : valeur;
  }
  return {
    id: e.id,
    ts: e.ts,
    kind: e.kind,
    actor: pseudonymiserActeur(e.actor),
    payload,
    champs_masques: masques,
    prev_event_id: e.prev_event_id,
  };
}
