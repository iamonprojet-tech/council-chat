import type { Mode } from "./types.ts";

export const MODE_LABEL: Record<Mode, string> = {
  direct: "Direct",
  group: "Groupe",
  debate: "Débat",
  discussion: "Discussion",
  boss: "Boss",
};

export const MODE_INFO: Record<
  Mode,
  { label: string; icon: string; desc: string }
> = {
  direct: {
    label: "Direct",
    icon: "💬",
    desc: "Dialogue 1-to-1 avec l'IA de ton choix",
  },
  group: {
    label: "Groupe",
    icon: "👥",
    desc: "Chaque IA répond une fois à ton prompt",
  },
  debate: {
    label: "Débat",
    icon: "⚖️",
    desc: "3 rounds contradictoires + synthèse d'un juge",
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
};

export const MODES: Mode[] = ["direct", "group", "debate", "discussion", "boss"];
