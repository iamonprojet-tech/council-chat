// P2 v1 (frontier) — Routing par intention : suggère le mode council le mieux
// adapté à un message. ADVISORY (n'impose rien) : l'UI/Bibi peut suivre ou non.
//
// Heuristique lexicale déterministe (FR + EN). Un classifieur LLM pourra
// l'affiner en P2.x. Modes possibles = ceux de l'orchestrateur :
//   direct | debate | discussion | boss | group

export type CouncilMode = "direct" | "debate" | "discussion" | "boss" | "group";

/**
 * Colonne OS (mode "boby") — distingue une intention qui demande une RÉPONSE
 * (council) d'une intention qui demande une ACTION/un livrable (moteur builder).
 */
export type IntentKind = "answer" | "act";

export interface IntentRoute {
  mode: CouncilMode;
  /** answer = répondre (council) ; act = exécuter/construire (moteur). */
  kind: IntentKind;
  /** Justification courte (affichable). */
  reason: string;
  /** 0..1 — force du signal (nb de mots-clés normalisé). */
  confidence: number;
}

// Mots-clés d'ACTION/BUILD : si présents → la requête demande de FAIRE quelque
// chose (créer/modifier/déployer un artefact), pas juste répondre. FR + EN.
const ACTION_KEYWORDS: string[] = [
  "crée", "créer", "cree", "ajoute", "modifie", "corrige", "répare", "repare", "fix ", "fixe",
  "écris", "ecris", "supprime", "déploie", "deploie", "deploy", "exécute", "execute", " run ",
  "fais ", "fais-", "génère", "genere", "commit", "push", "installe", "refacto", "refactor",
  "ouvre une pr", "open a pr", "fais une pr", "build", "implémente", "implemente", "code ",
  "mets à jour", "met à jour", "update ", "renomme", "déplace", "deplace", "configure",
];

// Une QUESTION / demande d'explication reste "answer" MÊME si elle contient un
// verbe d'action (ex: "explique comment CRÉER un test" → answer, pas act). On
// garde-fou en tête de detectKind pour éviter les faux positifs (review OS spine).
const QUESTION_START =
  /^\s*(comment|pourquoi|quel|quelle|quels|quelles|qu['e’ ]|est[- ]ce|c'?est quoi|explique|dis[- ]moi|décris|decris|montre[- ]moi|que penses|que pense|peux[- ]tu|à quoi|a quoi|faut[- ]il|when|why|how|what|which|explain|describe|tell me|should i)\b/i;

function detectKind(t: string): IntentKind {
  const trimmed = t.trim();
  // 1. Marqueur interrogatif explicite OU début interrogatif/explicatif → answer.
  if (trimmed.includes("?") || QUESTION_START.test(trimmed)) return "answer";
  // 2. Sinon, un mot-clé d'action/intention de faire → act.
  for (const kw of ACTION_KEYWORDS) {
    if (t.includes(kw)) return "act";
  }
  return "answer";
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
  kind: "answer",
  reason: "pas de signal fort → réponse directe par défaut",
  confidence: 0,
};

/** Suggère un mode + un kind (answer/act) pour le message. Advisory. */
export function routeIntent(text: string): IntentRoute {
  if (typeof text !== "string" || text.trim().length === 0) return DEFAULT;
  const t = text.toLowerCase();
  const kind = detectKind(t);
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
  if (!best) return { ...DEFAULT, kind };
  return {
    mode: best.rule.mode,
    kind,
    reason: best.rule.reason,
    confidence: Math.min(1, best.score / 3),
  };
}
