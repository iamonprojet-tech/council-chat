import type { Mode } from "./types.ts";

export const MODE_LABEL: Record<Mode, string> = {
  direct: "Chacun répond",
  group: "Groupe",
  debate: "Débat",
  discussion: "Discussion",
  boss: "Boss",
  agentique: "Tâche autonome",
  projet: "Projet",
  boby: "boby choisit",
};

export const MODE_INFO: Record<
  Mode,
  { label: string; icon: string; desc: string }
> = {
  // Le libellé promettait un « tête-à-tête » alors que le mode diffuse à TOUS
  // les participants sélectionnés (cf orchestrator.ts, fan-out council). Le
  // comportement est voulu ; c'est la description qui mentait — audit UI
  // 2026-08-10, P1 #7.
  direct: {
    label: "Chacun répond",
    icon: "💬",
    desc: "Chaque IA choisie répond de son côté, en même temps. Coût : une réponse par IA.",
  },
  group: {
    label: "Groupe",
    icon: "👥",
    desc: "Chaque IA répond à son tour, en lisant les réponses précédentes.",
  },
  debate: {
    label: "Débat",
    icon: "⚖️",
    desc: "Les IA se répondent sur 3 tours, puis l'une d'elles tranche. Coût : plusieurs réponses par IA.",
  },
  discussion: {
    label: "Discussion",
    icon: "🔄",
    desc: "Les IA discutent entre elles jusqu'à une limite de tours que vous fixez.",
  },
  // Brief 2 v0.92.0 — Boss : chef + auditeurs + synthèse + workflow approve.
  boss: {
    label: "Boss",
    icon: "👑",
    desc: "Une IA propose, les autres critiquent, puis un plan est rédigé.",
  },
  // 30-mai — Agentique : un agent self-healing qui appelle des outils (boucle
  // plan→outil→observe→corrige), gated par agentic.loop.enabled.
  agentique: {
    label: "Tâche autonome",
    icon: "🤖",
    desc: "Une IA agit seule avec des outils (fichiers, recherche…) pour accomplir la demande. Vous validez les actions sensibles.",
  },
  // Boby builder — moteur multi-IA : plan(council) → exécution → revue → livraison.
  projet: {
    label: "Projet",
    icon: "🏗️",
    desc: "Plusieurs IA préparent, réalisent, relisent et livrent un projet. Le plus complet et le plus coûteux : à réserver aux vraies réalisations.",
  },
  // Colonne OS — entrée unifiée : tu tapes n'importe quoi, boby comprend et route
  // (répondre via le council OU exécuter/construire via le moteur).
  boby: {
    label: "boby choisit",
    icon: "🤖",
    desc: "Décrivez ce que vous voulez : boby choisit comment faire (répondre, chercher ou réaliser). Mode conseillé.",
  },
};

// Sélecteur : group + boss retirés (décision Bibi 30-mai). agentique = agent solo
// rapide ; projet = moteur multi-IA complet (plan→exécution→revue→livraison).
// Les modes group/boss restent dans le type pour les conversations existantes.
// "boby" en tête = l'entrée par défaut/recommandée (l'OS qui auto-route).
export const MODES: Mode[] = ["boby", "direct", "debate", "discussion", "agentique", "projet"];
