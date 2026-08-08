import type { Mode } from "./types.ts";

export const MODE_LABEL: Record<Mode, string> = {
  direct: "Direct",
  group: "Groupe",
  debate: "Revue",
  discussion: "Équipe",
  boss: "Boss",
  agentique: "Agentique",
  projet: "Construire",
  boby: "Auto",
};

export const MODE_INFO: Record<
  Mode,
  { label: string; icon: string; desc: string }
> = {
  direct: {
    label: "Direct",
    icon: "💬",
    desc: "Travaille avec une IA précise, sans réunion inutile.",
  },
  group: {
    label: "Groupe",
    icon: "👥",
    desc: "Mode historique conservé pour les anciennes conversations.",
  },
  debate: {
    label: "Revue",
    icon: "⚖️",
    desc: "Propositions indépendantes, critiques croisées puis décision du juge.",
  },
  discussion: {
    label: "Équipe",
    icon: "🔄",
    desc: "Claude, Codex, Gemini, Kimi et les modèles locaux collaborent.",
  },
  boss: {
    label: "Boss",
    icon: "👑",
    desc: "Mode historique conservé pour les anciennes conversations.",
  },
  agentique: {
    label: "Agentique",
    icon: "🤖",
    desc: "Boucle autonome spécialisée, accessible depuis les missions avancées.",
  },
  projet: {
    label: "Construire",
    icon: "🏗️",
    desc: "Planifie, exécute, teste et fait relire un travail dans le vrai dépôt.",
  },
  boby: {
    label: "Auto",
    icon: "🧭",
    desc: "Boby choisit le parcours le plus économique selon la demande.",
  },
};

// Le sélecteur principal reste volontairement court. Les modes historiques et
// expérimentaux restent dans le type et continuent d'ouvrir les anciennes
// conversations, mais ne polluent plus le parcours de travail quotidien.
export const MODES: Mode[] = ["boby", "direct", "discussion", "debate", "projet"];
