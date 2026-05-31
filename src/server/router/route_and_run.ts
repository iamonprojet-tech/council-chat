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

export interface RouteAndRunOptions {
  text: string;
  emit: Emit;
  /** Le moteur est-il activable (engine.enabled) ? Sinon "act" retombe sur "answer". */
  canAct: boolean;
  /** Exécuteur "répondre" : fan-out council (fourni par l'appelant). */
  runAnswer: () => Promise<void>;
  /** Exécuteur "agir" : moteur builder (fourni par l'appelant). */
  runAct: () => Promise<void>;
}

/**
 * Route la requête puis lance l'exécuteur correspondant. Renvoie la route
 * EFFECTIVE (kind ajusté si "act" demandé mais moteur indisponible).
 */
export async function routeAndRun(opts: RouteAndRunOptions): Promise<IntentRoute> {
  const route = routeIntent(opts.text);
  const doAct = route.kind === "act" && opts.canAct;
  const effective: IntentRoute = { ...route, kind: doAct ? "act" : "answer" };
  if (doAct) {
    await opts.runAct();
  } else {
    await opts.runAnswer();
  }
  return effective;
}
