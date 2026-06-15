// Colonne vertébrale "OS" (mode "boby") — un point d'entrée unique qui CLASSE
// l'intention d'une requête en langage naturel et la ROUTE vers le bon exécuteur :
//   - "answer" → le council répond (fan-out).
//   - "act"    → le moteur builder exécute/construit (plan→exécution→revue→livraison).
//
// Découplé : l'appelant (orchestrateur web, plus tard Telegram) fournit les deux
// exécuteurs en callbacks AVEC leur contexte (participants, history, projet…), donc
// ce module ne dépend ni de l'orchestrateur ni du moteur — juste de routeIntent.

import type { Emit } from "../protocol.ts";
import { routeIntent, type IntentRoute } from "../council/intent_router.ts";
import { isBrainRouterEnabled } from "../council/brain_config.ts";
import {
  routeBrain,
  intentRouteToDecision,
  type RouterDecision,
} from "../council/brain_router.ts";
import { insertAuditEvent } from "../db.ts";
import { createHash } from "node:crypto";

/** Empreinte du texte user pour l'audit (jamais le prompt brut dans la chaîne). */
function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export interface RouteAndRunOptions {
  text: string;
  emit: Emit;
  /** Le moteur est-il activable (engine.enabled) ? Sinon "act" retombe sur "answer". */
  canAct: boolean;
  /**
   * Exécuteur "répondre" : fan-out council (fourni par l'appelant). Reçoit la
   * décision du cerveau (ou null si flag OFF / fallback) pour injecter les
   * experts choisis (PR#2). Une closure 0-arg reste compatible.
   */
  runAnswer: (decision: RouterDecision | null) => Promise<void>;
  /** Exécuteur "agir" : moteur builder (fourni par l'appelant). */
  runAct: () => Promise<void>;
}

/**
 * Dépendances injectables (tests) — défauts = comportement prod réel. Permet de
 * tester le branchement du cerveau SANS spawner le CLI `claude`.
 */
export interface RouteAndRunDeps {
  brainEnabled?: () => boolean;
  routeBrain?: (text: string) => Promise<RouterDecision>;
}

/**
 * Route la requête puis lance l'exécuteur correspondant. Renvoie la route
 * EFFECTIVE (kind ajusté si "act" demandé mais moteur indisponible).
 *
 * Cerveau (flag `brain.router.enabled`) : si ON, la SOURCE de la route devient un
 * appel LLM (`routeBrain`) au lieu du keyword-matcher ; sur erreur LLM, fallback
 * keyword. Si OFF (défaut), la SOURCE reste le keyword-matcher.
 *
 * Filet sécu intérimaire (audit egress 2026-06-05 + audit 2026-06-15 F3) : DANS
 * LES DEUX MODES (cerveau ON et keyword par défaut), une ACTION (`kind:"act"`)
 * n'est PAS auto-exécutée — on surface (event + audit) et on retombe sur une
 * réponse council, en attendant le cycle approve→resume (PR fix-501). Le moteur
 * reste joignable explicitement via le mode "projet" 🏗️. Avant F3, le mode
 * keyword laissait une action déclenchée par un mot-clé (chat OU Telegram, donc
 * contenu non-fiable) partir DIRECT en runEngine sans approbation.
 */
export async function routeAndRun(
  opts: RouteAndRunOptions,
  deps: RouteAndRunDeps = {},
): Promise<IntentRoute> {
  const brainEnabled = deps.brainEnabled ?? isBrainRouterEnabled;
  const brain = deps.routeBrain ?? routeBrain;

  let route: IntentRoute;
  let decision: RouterDecision | null = null;
  if (brainEnabled()) {
    try {
      decision = await brain(opts.text);
      route = decision;
    } catch {
      // LLM KO sous le cerveau ⇒ keyword. On MATÉRIALISE la route de repli en
      // décision (intentRouteToDecision force requires_approval pour un act) afin
      // que le gate ci-dessous s'applique AUSSI au fallback — sinon le filet sécu
      // fuirait par le chemin de repli (revue adversariale C-1, 2026-06-05).
      decision = intentRouteToDecision(routeIntent(opts.text));
      route = decision;
    }
  } else {
    // FLAG OFF (défaut) : la SOURCE de la route reste le keyword-matcher. Mais si
    // c'est une ACTION, on MATÉRIALISE une décision (intentRouteToDecision force
    // requires_approval) pour que le filet sécu ci-dessous l'attrape AUSSI en mode
    // keyword (audit 2026-06-15, F3) — sinon une action déclenchée par un simple
    // mot-clé partait DIRECT en runEngine sans approbation. Une QUESTION garde
    // decision=null ⇒ chemin council strictement inchangé (0 régression).
    const kw = routeIntent(opts.text);
    if (kw.kind === "act") {
      decision = intentRouteToDecision(kw);
      route = decision;
    } else {
      route = kw;
    }
  }

  const wantsAct = route.kind === "act" && opts.canAct;

  // Filet sécu FAIL-CLOSED LOCAL (revue Codex M-1 + audit F3) : DANS LES DEUX
  // MODES, AUCUNE action (kind:"act") ne s'auto-exécute — on surface pour
  // approbation, SANS dépendre du flag requires_approval de la décision.
  // route_and_run est l'enforceur indépendant ; un mis-routing ou une décision
  // injectée ne peut pas faire fuir une exécution non-approuvée. Le moteur reste
  // joignable explicitement via le mode "projet".
  if (decision && wantsAct) {
    opts.emit({
      type: "routing.requires_approval",
      intent: decision.intent,
      risk: decision.risk,
      reason: decision.reason,
    });
    try {
      // Audit : empreinte + longueur, JAMAIS le prompt brut (revue Codex M-3) —
      // la chaîne hash-chain part en R2 Object Lock 30j, pas de PII durable.
      insertAuditEvent("routing.requires_approval", "brain-router", {
        intent: decision.intent,
        risk: decision.risk,
        reason: decision.reason,
        text_sha256: sha256(opts.text),
        text_len: opts.text.length,
      });
    } catch {
      /* l'audit ne doit jamais casser le routing */
    }
    const gated: IntentRoute = { ...route, kind: "answer" };
    await opts.runAnswer(decision);
    return gated;
  }

  if (decision) {
    opts.emit({
      type: "routing.classified",
      mode: decision.mode,
      kind: wantsAct ? "act" : "answer",
      risk: decision.risk,
      reason: decision.reason,
    });
  }

  const effective: IntentRoute = { ...route, kind: wantsAct ? "act" : "answer" };
  if (wantsAct) {
    await opts.runAct();
  } else {
    await opts.runAnswer(decision);
  }
  return effective;
}
