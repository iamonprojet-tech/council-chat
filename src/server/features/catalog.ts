// Spec 021 — catalogue fermé des fonctions activables depuis l'écran Réglages.
//
// Seules ces 21 clés booléennes sont lisibles et modifiables par
// `/api/settings/features` : aucune écriture de clé arbitraire. L'état est lu par
// la fonction que le code utilise vraiment, l'écriture stocke "true"/"false"
// (accepté par tous ces lecteurs). Aucune valeur par défaut n'est changée.

import { getSetting, setSetting } from "../db.ts";
import { isEngineEnabled, isEnginePlanApprovalEnabled, isEngineTelegramEnabled } from "../engine/config.ts";
import { isAgenticLoopEnabled } from "../agentic/config.ts";
import { isDaemonEnabled, isDaemonRunning } from "../autonomy/daemon.ts";
import { isFastPoolEnabled } from "../council/fast_pool.ts";
import { isBrainRouterEnabled } from "../council/brain_config.ts";
import { isAnswerGroundingEnabled } from "../council/answer_grounding.ts";
import { isCliHooksEnabled, isCliHooksEnforce } from "../cli_hooks/config.ts";
import { getGuardSettings } from "../guard/config.ts";
import { isCyberModeEnabled } from "../prompts/cyber_context.ts";
import { isWorkOrderPolicyEnabled } from "../policy/workorder_audit.ts";
import { isPacksEnabled } from "../packs/routes.ts";
import { isToolsCatalogEnabled } from "../tools_catalog/routes.ts";
import { isNavigateurEnabled } from "../navigateur/config.ts";

export type FeatureGroup = "essentiel" | "avance";

interface FeatureDef {
  key: string;
  label: string;
  description: string;
  group: FeatureGroup;
  /** Ne prend effet qu'au prochain démarrage de boby. */
  restart_required: boolean;
  /** Clé d'un autre réglage sans lequel celui-ci reste sans effet. */
  requires: string | null;
  read: () => boolean;
}

export interface FeatureState {
  key: string;
  label: string;
  description: string;
  group: FeatureGroup;
  restart_required: boolean;
  requires: string | null;
  enabled: boolean;
  /** Valeur enregistrée différente de ce qui tourne : redémarrage en attente. */
  restart_pending: boolean;
}

const DEFS: readonly FeatureDef[] = [
  {
    key: "council.fast_pool.enabled",
    label: "Conseil rapide",
    description:
      "Pour une question, boby n'interroge que quelques IA rapides au lieu du conseil complet : réponse plus vite et moins chère. Écris « conseil complet » pour avoir tout le monde.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isFastPoolEnabled,
  },
  {
    key: "council.chatham_house.enabled",
    label: "Débat anonyme",
    description:
      "Pendant un débat, chaque IA lit les avis des autres sans savoir qui les a écrits : elle juge les idées, pas la marque.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: () => getSetting("council.chatham_house.enabled") === "true",
  },
  {
    key: "brain.router.enabled",
    label: "Aiguillage par IA",
    description:
      "Une IA lit votre demande et choisit les bons experts et outils, au lieu d'une simple détection par mots-clés.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isBrainRouterEnabled,
  },
  {
    key: "answer.search_grounding.enabled",
    label: "Recherche web avant de répondre",
    description:
      "Les IA qui savent chercher sur le web le font quand la question le demande, sans clé ni coût en plus : Codex avec sa recherche intégrée, Claude de lui-même. Les autres IA répondent sans chercher.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isAnswerGroundingEnabled,
  },
  {
    key: "engine.plan_approval.enabled",
    label: "Valider le plan avant d'agir",
    description:
      "En Mode Projet, boby vous montre son plan et attend votre accord avant de toucher aux fichiers.",
    group: "essentiel",
    restart_required: false,
    requires: "engine.enabled",
    read: isEnginePlanApprovalEnabled,
  },
  {
    key: "engine.telegram.enabled",
    label: "Projets depuis Telegram",
    description:
      "Une tâche envoyée à boby sur Telegram est confiée au Mode Projet, et vous recevez un compte rendu à la fin.",
    group: "essentiel",
    restart_required: false,
    requires: "engine.enabled",
    read: isEngineTelegramEnabled,
  },
  {
    key: "cli_hooks.enabled",
    label: "Suivi en direct de Claude Code et Codex",
    description:
      "Le cockpit voit en direct chaque action des agents Claude Code et Codex (lecture, écriture, commande). Observation seulement : rien n'est bloqué.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isCliHooksEnabled,
  },
  {
    key: "workorder.policy.enabled",
    label: "Avis de la politique de sécurité",
    description:
      "Quand vous approuvez un ordre de travail, boby le compare à sa politique de sécurité et note l'avis dans le journal. Ne bloque rien : votre décision reste celle qui compte.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isWorkOrderPolicyEnabled,
  },
  {
    key: "day.screen.enabled",
    label: "Ma journée",
    description:
      "Ajoute l'écran « Ma journée » : ce qui attend votre validation, les travaux du jour et ceux à reprendre, lisibles en une minute. Aucune notification.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: () => getSetting("day.screen.enabled") === "true",
  },
  {
    key: "packs.enabled",
    label: "Packs métier",
    description:
      "Ajoute l'écran « Packs » : installez d'un clic les skills d'un métier (par exemple ingénieur). Aucun outil n'est connecté et aucun bot n'est allumé sans vous.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isPacksEnabled,
  },
  {
    key: "tools.catalog.enabled",
    label: "Catalogue d'outils",
    description:
      "Rend lisible la liste des outils que boby sait utiliser, avec l'état de leurs conditions d'utilisation, pour le futur écran « Ajouter un outil ». Lecture seule : rien n'est connecté.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    read: isToolsCatalogEnabled,
  },
  {
    key: "ui.v2.enabled",
    label: "Nouvelle interface",
    description:
      "Affiche la nouvelle présentation de boby : menu latéral par espaces (Accueil, À valider, Discuter, Travaux, Bibliothèque), barre d'état, couleurs et typographie revues, réponses des IA en caractères de lecture ; portraits pour Claude, Codex, Gemini, DeepSeek, Kimi, Grok et l'IA locale (les autres IA gardent leur logo). S'applique en quittant Réglages.",
    group: "essentiel",
    restart_required: false,
    requires: null,
    // Allumée par défaut (décision de Bibi, 16 oct.) : éteinte seulement si réglée à « false ».
    read: () => getSetting("ui.v2.enabled") !== "false",
  },
  {
    key: "ui.v3.enabled",
    label: "Interface v3",
    description:
      "Applique la présentation v3 de boby, écran par écran à mesure qu'ils sont refaits : une seule encre, quatre arrondis, ombres réservées à ce qui flotte. Les écrans pas encore refaits restent comme dans la nouvelle interface. Éteint : retour immédiat à la nouvelle interface. S'applique en quittant Réglages.",
    group: "essentiel",
    restart_required: false,
    requires: "ui.v2.enabled",
    // Allumée par défaut (décision de Bibi, 16 oct.) : éteinte seulement si réglée à « false ».
    read: () => getSetting("ui.v3.enabled") !== "false",
  },
  {
    key: "ui.expert.enabled",
    label: "Mode Expert",
    description:
      "Montre ce que le mode Simple range : Studio, Atelier, Missions et le terminal. Se règle aussi dans le pied du menu latéral.",
    group: "essentiel",
    restart_required: false,
    requires: "ui.v3.enabled",
    read: () => getSetting("ui.expert.enabled") === "true",
  },
  {
    key: "engine.enabled",
    label: "Mode Projet (plusieurs IA)",
    description:
      "Plusieurs IA planifient, codent et se relisent sur un projet. Elles écrivent de vrais fichiers dans le dossier de travail.",
    group: "avance",
    restart_required: false,
    requires: null,
    read: isEngineEnabled,
  },
  {
    key: "agentic.loop.enabled",
    label: "Mode Agentique",
    description:
      "Une IA enchaîne seule plan, outils et corrections jusqu'au bout de la tâche. Elle peut utiliser des outils qui agissent (fichiers, connecteurs).",
    group: "avance",
    restart_required: false,
    requires: null,
    read: isAgenticLoopEnabled,
  },
  {
    key: "navigateur.enabled",
    label: "Navigateur pour les IA",
    description:
      "Claude et Codex peuvent aller sur un site, lire la page, cliquer, remplir un champ et vous montrer une capture, dans un navigateur à part (jamais le vôtre). Elles n'écrivent jamais de mot de passe ni de numéro de carte, et un bouton qui envoie, paie ou supprime attend votre accord dans « À valider » (2 minutes pour répondre).",
    group: "avance",
    restart_required: false,
    requires: null,
    read: isNavigateurEnabled,
  },
  {
    key: "autonomy.daemon.enabled",
    label: "Surveillance autonome",
    description:
      "En arrière-plan, boby inspecte régulièrement sa santé, ses journaux et ses PR, puis vous propose des actions à valider.",
    group: "avance",
    restart_required: true,
    requires: null,
    read: isDaemonEnabled,
  },
  {
    key: "cli_hooks.enforce",
    label: "Bloquer les actions dangereuses des agents",
    description:
      "Le suivi en direct peut refuser une action de Claude Code ou Codex jugée dangereuse, hors budget ou répétée en boucle. Peut interrompre un travail en cours.",
    group: "avance",
    restart_required: false,
    requires: "cli_hooks.enabled",
    read: isCliHooksEnforce,
  },
  {
    key: "guard.hard_stop",
    label: "Arrêt dur des runs qui dérapent",
    description:
      "Le garde-fou peut arrêter net une tâche autonome qui tourne en rond ou dépense trop. Éteint, il se contente de la brider.",
    group: "avance",
    restart_required: false,
    requires: null,
    read: () => getGuardSettings().hard_stop,
  },
  {
    key: "cyber_mode.enabled",
    label: "Mode cyber",
    description:
      "Les IA raisonnent en experts sécurité (attaque et défense) pour auditer vos propres systèmes. À n'allumer que pour ce travail.",
    group: "avance",
    restart_required: false,
    requires: null,
    read: isCyberModeEnabled,
  },
];

const BY_KEY: ReadonlyMap<string, FeatureDef> = new Map(DEFS.map((d) => [d.key, d]));

function stateOf(def: FeatureDef): FeatureState {
  const enabled = def.read();
  return {
    key: def.key,
    label: def.label,
    description: def.description,
    group: def.group,
    restart_required: def.restart_required,
    requires: def.requires,
    enabled,
    restart_pending: def.key === "autonomy.daemon.enabled" ? enabled !== isDaemonRunning() : false,
  };
}

export function listFeatures(): FeatureState[] {
  return DEFS.map(stateOf);
}

export interface FeaturePatch {
  key: string;
  value: boolean;
}

/**
 * Valide le corps de `POST /api/settings/features` : `{ key, value, confirm? }`
 * exactement, clé du catalogue, booléens stricts, `confirm: true` exigé pour un
 * réglage avancé.
 */
export function validateFeaturePatch(body: unknown): { ok: true; patch: FeaturePatch } | { ok: false; error: string } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "corps JSON objet requis" };
  }
  const b = body as Record<string, unknown>;
  for (const field of Object.keys(b)) {
    if (field !== "key" && field !== "value" && field !== "confirm") return { ok: false, error: `champ inconnu : ${field}` };
  }
  const def = typeof b.key === "string" ? BY_KEY.get(b.key) : undefined;
  if (!def) return { ok: false, error: "réglage inconnu" };
  if (typeof b.value !== "boolean") return { ok: false, error: "value : booléen requis" };
  if (b.confirm !== undefined && typeof b.confirm !== "boolean") return { ok: false, error: "confirm : booléen requis" };
  if (def.group === "avance" && b.confirm !== true) {
    return { ok: false, error: "réglage avancé : confirmation explicite requise (confirm: true)" };
  }
  return { ok: true, patch: { key: def.key, value: b.value } };
}

/** Applique un patch validé ; renvoie l'état avant et après. */
export function applyFeaturePatch(patch: FeaturePatch): { before: boolean; feature: FeatureState } {
  const def = BY_KEY.get(patch.key)!;
  const before = def.read();
  if (before !== patch.value) setSetting(def.key, patch.value ? "true" : "false");
  return { before, feature: stateOf(def) };
}
