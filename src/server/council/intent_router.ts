// P2 v1 (frontier) — Routing par intention : suggère le mode council le mieux
// adapté à un message. ADVISORY (n'impose rien) : l'UI/Bibi peut suivre ou non.
//
// Heuristique lexicale déterministe (FR + EN). Un classifieur LLM pourra
// l'affiner en P2.x. Modes possibles = ceux de l'orchestrateur :
//   direct | debate | discussion | boss | group

export type CouncilMode = "direct" | "debate" | "discussion" | "boss" | "group";

export interface IntentRoute {
  mode: CouncilMode;
  /** Justification courte (affichable). */
  reason: string;
  /** 0..1 — force du signal (nb de mots-clés normalisé). */
  confidence: number;
}

interface Rule {
  mode: CouncilMode;
  reason: string;
  keywords: string[];
}

// Ordre = priorité (premier qui gagne au score égal).
const RULES: Rule[] = [
  {
    mode: "boss",
    reason: "planification / projet → un chef propose, des auditeurs critiquent",
    keywords: ["plan", "projet", "stratégie", "strategy", "roadmap", "architecture", "conçois", "design", "étapes", "organise"],
  },
  {
    mode: "debate",
    reason: "décision / comparaison → débat multi-IA + juge",
    keywords: ["compare", "comparer", "versus", " vs ", "meilleur", "faut-il", "devrait", "décide", "decide", "avis", "pour ou contre", "trade-off", "choisir", "lequel"],
  },
  {
    mode: "discussion",
    reason: "exploration ouverte → salon de discussion entre IA",
    keywords: ["brainstorm", "idées", "ideas", "discute", "explore", "remue-méninge", "et si", "imagine"],
  },
  {
    mode: "direct",
    reason: "action / exécution → réponse directe (boucle agentique si activée)",
    keywords: ["envoie", "crée", "créer", "supprime", "déploie", "deploy", "lis ", "exécute", "execute", "run ", "fais", "génère", "commit", "push", "installe"],
  },
];

const DEFAULT: IntentRoute = {
  mode: "direct",
  reason: "pas de signal fort → réponse directe par défaut",
  confidence: 0,
};

/** Suggère un mode pour le message. Ne décide JAMAIS seul (advisory). */
export function routeIntent(text: string): IntentRoute {
  if (typeof text !== "string" || text.trim().length === 0) return DEFAULT;
  const t = text.toLowerCase();
  let best: { rule: Rule; score: number } | null = null;
  for (const rule of RULES) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (t.includes(kw)) score++;
    }
    if (score > 0 && (best === null || score > best.score)) {
      best = { rule, score };
    }
  }
  if (!best) return DEFAULT;
  return {
    mode: best.rule.mode,
    reason: best.rule.reason,
    confidence: Math.min(1, best.score / 3),
  };
}
