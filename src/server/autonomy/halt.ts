// Kill-switch GLOBAL d'autonomie (J1 — stop-risk, cross-review codex+gemini+claude).
//
// Une SEULE source de vérité (setting "autonomy.halt") coupe TOUTE exécution
// autonome de boby : daemon d'autonomie, boucle agentique (runAgenticLoop /
// resumeAgenticLoop), et — transitivement — le moteur (engine), qui exécute via
// la boucle agentique. Fail-closed : tant que le flag est posé, aucun nouveau
// run ne démarre, et un run en cours s'arrête à la PROCHAINE frontière
// d'itération. Réversible (clear). Chaque pose/levée est auditée (hash-chain).
//
// Pourquoi un cran AU-DESSUS des killswitch existants : il existe déjà un
// killswitch PAR connecteur (registry.ts `killswitch:<id>`) et un panic de
// session, mais AUCUN interrupteur unique qui fige toute l'autonomie d'un geste.
// Pour un cockpit qui (à terme) exécute des actions à effet de bord sous mandat,
// c'est le « stop everything now » atteignable depuis l'UI ET Telegram.
//
// Points d'enforcement (audités cross-review codex, 5 tours) :
//   - daemon : entrée runCycle + après scan + entre chaque proposition + avant notif ;
//   - boucle agentique : start, resume, tête de driveLoop, ET pre-dispatch (anti-TOCTOU
//     après driver.complete) ;
//   - workflows executor : entrée execute + entre chaque vague + avant chaque retry ;
//   - moteur run_engine : entrée + entre la phase PLAN et la phase EXÉCUTION.
//
// CONTRAT = annulation COOPÉRATIVE : le halt stoppe au PROCHAIN checkpoint
// (frontière de boucle / itération / vague / étape / phase), PAS au milieu d'une
// opération atomique déjà en vol. Conséquences ASSUMÉES (pas de fausse sécurité) :
//   - un process enfant DÉJÀ spawné au milieu d'un outil n'est PAS SIGKILL — il
//     reste borné par son propre timeout/AbortSignal (hard-kill de tous les runs
//     en vol via un registre = follow-up explicite) ;
//   - les scanners read-only du daemon tournent en parallèle (Promise.all) : un
//     halt posé pendant le scan les laisse finir (aucun effet de bord — les effets
//     de bord, propositions/notifs, sont gardés séparément en aval).

import { getSetting, setSetting, insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";

/** Clé de setting unique. Absente / "0" / "false" ⇒ autonomie autorisée. */
const HALT_KEY = "autonomy.halt";

// F7 (audit 2026-06-15) : hooks exécutés quand le halt est POSÉ (true). Permet
// de câbler un hard-kill des runs en vol (SIGKILL via killAllActiveRuns) SANS
// importer executor.ts ici (découplage → zéro risque de cycle ; le câblage se
// fait une fois au démarrage dans index.ts). L'annulation reste coopérative pour
// le reste (frontières d'itération) ; ce hook ajoute le SIGKILL des process déjà
// spawné, supprimant l'overshoot « ~1 opération en vol ».
const onHaltHooks: Array<() => void> = [];

/** Enregistre un hook exécuté à CHAQUE pose du halt (idempotent côté hook). */
export function registerOnHalt(fn: () => void): void {
  onHaltHooks.push(fn);
}

/** Levée quand un point d'entrée autonome refuse de démarrer car halt actif. */
export class AutonomyHaltedError extends Error {
  constructor(context: string) {
    super(`autonomie suspendue (kill-switch global "${HALT_KEY}" actif) — ${context}`);
    this.name = "AutonomyHaltedError";
  }
}

/** true si le kill-switch global est posé. Lecture DB (négligeable, db chargée). */
export function isAutonomyHalted(): boolean {
  const s = getSetting(HALT_KEY);
  return s === "1" || s === "true";
}

/**
 * Pose (true) ou lève (false) le kill-switch global. Audité dans la hash-chain
 * (kind "autonomy.halt"). `actor` = qui a déclenché (défaut "user").
 */
export function setAutonomyHalt(halted: boolean, actor = "user"): void {
  // Flag posé D'ABORD (le gate coopératif bloque tout nouveau run), PUIS hard-kill
  // des runs en vol via les hooks (F7) — l'ordre garantit qu'un run tué ne peut pas
  // redémarrer entre le kill et la pose du flag.
  setSetting(HALT_KEY, halted ? "1" : "0");
  insertAuditEvent("autonomy.halt", actor, { halted });
  if (halted) {
    for (const fn of onHaltHooks) {
      try {
        fn();
      } catch (err) {
        // Un hook (ex: kill) ne doit JAMAIS empêcher la pose effective du halt ;
        // mais on ne l'avale pas en silence (un kill raté doit être visible).
        log("error", { msg: "autonomy.halt hook failed", error: (err as Error)?.message ?? String(err) });
      }
    }
  }
}

/** Throw AutonomyHaltedError si le kill-switch est posé. No-op sinon. */
export function assertAutonomyNotHalted(context: string): void {
  if (isAutonomyHalted()) throw new AutonomyHaltedError(context);
}
