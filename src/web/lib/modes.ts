import type { Mode } from "./types.ts";

export const MODE_LABEL: Record<Mode, string> = {
  direct: "Direct",
  group: "Groupe",
  debate: "Débat",
  discussion: "Discussion",
  boss: "Boss",
  agentique: "Agentique",
  projet: "Projet",
  boby: "boby",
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
    label: "Direct",
    icon: "💬",
    desc: "Les IA sélectionnées répondent en parallèle, une passe chacune",
  },
  group: {
    label: "Groupe",
    icon: "👥",
    desc: "Chaque IA répond une fois, en séquence, en voyant les précédentes",
  },
  debate: {
    label: "Débat",
    icon: "⚖️",
    desc: "3 tours contradictoires + synthèse d'un juge",
  },
  discussion: {
    label: "Discussion",
    icon: "🔄",
    desc: "Les IA dialoguent entre elles en boucle",
  },
  // Brief 2 v0.92.0 — Boss : chef + auditeurs + synthèse + workflow approve.
  boss: {
    label: "Boss",
    icon: "👑",
    desc: "Un chef propose, les auditeurs critiquent, synthèse + plan",
  },
  // 30-mai — Agentique : un agent self-healing qui appelle des outils (boucle
  // plan→outil→observe→corrige), gated par agentic.loop.enabled.
  agentique: {
    label: "Agentique",
    icon: "🤖",
    desc: "Un agent autonome qui appelle des outils pour accomplir ta demande",
  },
  // Boby builder — moteur multi-IA : plan(council) → exécution → revue → livraison.
  projet: {
    label: "Projet",
    icon: "🏗️",
    desc: "Plusieurs IA planifient, exécutent et livrent un projet de bout en bout",
  },
  // Colonne OS — entrée unifiée : tu tapes n'importe quoi, boby comprend et route
  // (répondre via le council OU exécuter/construire via le moteur).
  boby: {
    label: "boby",
    icon: "🤖",
    desc: "Dis n'importe quoi : boby comprend et route — répondre ou faire/livrer",
  },
};

// Sélecteur : group + boss retirés (décision Bibi 30-mai). agentique = agent solo
// rapide ; projet = moteur multi-IA complet (plan→exécution→revue→livraison).
// Les modes group/boss restent dans le type pour les conversations existantes.
// "boby" en tête = l'entrée par défaut/recommandée (l'OS qui auto-route).
export const MODES: Mode[] = ["boby", "direct", "debate", "discussion", "agentique", "projet"];
