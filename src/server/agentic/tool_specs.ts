// P1 v1 (frontier) — Construction des specs function-calling OpenAI depuis
// le tools_registry.
//
// L1.1 (frontier P1.x) : les outils LIVE high-value ont désormais un JSON Schema
// d'arguments RÉEL (curated_tool_schemas.ts) → le modèle remplit les bons champs
// À PLAT. Les outils sans schéma curé retombent sur le schéma générique
// `{ args: object }` (le modèle passe ses arguments dans `args`). Le bundle
// expose `flatFns` = l'ensemble des fnName en mode "args à plat" pour que la
// boucle (loop.ts) extraie correctement. Le `description` reste enrichi (server,
// risk, capabilities) pour guider le modèle.
//
// Les noms de fonction OpenAI doivent matcher ^[a-zA-Z0-9_-]{1,64}$. Les
// tool_id contiennent des points (`tavily.search`) → on sanitize (`.`→`__`) et
// on garde une reverse map fnName → tool_id pour redispatcher l'appel.

import { listAll, type ToolRegistryEntry } from "../mcp/gateway/tools_registry.ts";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";
import type { OpenAITool } from "../connectors/openrouter_base.ts";
import { curatedSchemaFor } from "./curated_tool_schemas.ts";
import { externalSchemaFor } from "../mcp/external/tool_schemas.ts";

/** Cap par défaut du nombre d'outils exposés (budget tokens du system prompt). */
export const DEFAULT_TOOL_CAP = 60;
const PER_SERVER_CAP = 4;

/** Schéma générique fallback : le modèle passe ses arguments dans `args`. */
const GENERIC_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    args: {
      type: "object",
      description: "Arguments de l'outil sous forme de paires clé/valeur (ex: {\"query\":\"...\"}).",
    },
  },
  required: ["args"],
  additionalProperties: false,
};

export interface ToolSpecBundle {
  /** Specs à passer au champ `tools` de l'API. */
  specs: OpenAITool[];
  /** fnName (sanitizé) → tool_id réel (registry). */
  reverseMap: Map<string, string>;
  /**
   * fnName dont le schéma est curé → arguments À PLAT (pas de wrapper `args`).
   * Absents ⇒ schéma générique `{ args }` (extraction "wrapped" tolérante).
   * Optionnel : un bundle de test peut l'omettre (= tout en mode wrapped).
   */
  flatFns?: Set<string>;
}

function rankRisk(level: "low" | "medium" | "high"): number {
  return level === "low" ? 0 : level === "medium" ? 1 : 2;
}

/** tool_id → nom de fonction OpenAI valide (^[a-zA-Z0-9_-]{1,64}$). */
export function sanitizeFnName(tool_id: string): string {
  const replaced = tool_id.replace(/\./g, "__").replace(/[^a-zA-Z0-9_-]/g, "_");
  return replaced.slice(0, 64);
}

function enrichDescription(e: ToolRegistryEntry): string {
  const desc = e.description.replace(/\s+/g, " ").trim().slice(0, 200);
  const flags = [`server=${e.server_id}`, `risk=${e.risk_level}`];
  if (e.capabilities.length > 0) flags.push(e.capabilities.join("/"));
  if (e.requires_confirm) flags.push("requires_confirm");
  return `${desc} [${flags.join(", ")}]`;
}

/**
 * Sélectionne les outils `ready` du registry de façon équitable (round-robin
 * par server, plafonné) — même esprit que buildAgencySection mais indépendant.
 */
export function selectReadyTools(cap: number = DEFAULT_TOOL_CAP): ToolRegistryEntry[] {
  let entries: ToolRegistryEntry[] = [];
  try {
    entries = listAll();
  } catch {
    return [];
  }
  const ready = entries
    .filter(isToolSelectableForAgents)
    .sort((a, b) => {
      const r = rankRisk(a.risk_level) - rankRisk(b.risk_level);
      if (r !== 0) return r;
      const c = a.category.localeCompare(b.category);
      if (c !== 0) return c;
      return a.tool_id.localeCompare(b.tool_id);
    });
  const byServer = new Map<string, ToolRegistryEntry[]>();
  for (const e of ready) {
    const arr = byServer.get(e.server_id) ?? [];
    arr.push(e);
    byServer.set(e.server_id, arr);
  }
  const out: ToolRegistryEntry[] = [];
  // 1re passe : top N par server (round-robin équitable).
  for (let i = 0; i < PER_SERVER_CAP && out.length < cap; i++) {
    for (const [, list] of byServer) {
      if (list[i] && out.length < cap) out.push(list[i]!);
    }
  }
  // 2e passe : reste si budget non saturé.
  for (const [, list] of byServer) {
    for (let i = PER_SERVER_CAP; i < list.length && out.length < cap; i++) {
      out.push(list[i]!);
    }
  }
  return out;
}

/**
 * Construit les specs OpenAI + la reverse map fnName → tool_id.
 * Gère les collisions de noms sanitizés (suffixe _2, _3, ...).
 */
export function buildToolSpecs(cap: number = DEFAULT_TOOL_CAP): ToolSpecBundle {
  return buildToolSpecsFromEntries(selectReadyTools(cap));
}

/**
 * Construit un bundle à partir d'une liste d'entrées EXPLICITE (pas le
 * round-robin/cap). Utilisé par le moteur builder pour garantir un toolset
 * focalisé (filesystem write/read, tavily, gh…) que le cap générique évince.
 */
export function buildToolSpecsFromEntries(ready: ToolRegistryEntry[]): ToolSpecBundle {
  const specs: OpenAITool[] = [];
  const reverseMap = new Map<string, string>();
  const flatFns = new Set<string>();
  const usedNames = new Set<string>();

  for (const e of ready) {
    let name = sanitizeFnName(e.tool_id);
    if (usedNames.has(name)) {
      let suffix = 2;
      const base = name.slice(0, 60); // laisse de la place au suffixe
      while (usedNames.has(`${base}_${suffix}`)) suffix++;
      name = `${base}_${suffix}`;
    }
    usedNames.add(name);
    reverseMap.set(name, e.tool_id);

    // L1.1 — schéma curé (args à plat) si dispo, sinon générique `{ args }`.
    // Outil d'un serveur ajouté : les paramètres relevés à sa découverte, réduits à leur structure.
    const curated = curatedSchemaFor(e.tool_id) ?? (e.server_id.startsWith("mcp:") ? externalSchemaFor(e.tool_id) : null);
    if (curated) flatFns.add(name);
    specs.push({
      type: "function",
      function: {
        name,
        description: enrichDescription(e),
        parameters: curated ?? GENERIC_PARAMETERS,
      },
    });
  }

  return { specs, reverseMap, flatFns };
}
