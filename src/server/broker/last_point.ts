// Spec 025 §5.4 : refus au dernier point des écritures externes directes, hors courtier. Réglage
// `broker.required_for_external_writes` (défaut OFF : aucun changement ; forçage ON du profil pilote = spec 016, non livrée) ;
// une origine bot est refusée quel que soit le réglage (§6.4). Appelé juste avant chaque appel sortant (gateway, MCP externes,
// intégrations live) et avant toute création de confirmation (porte de confirmation, dispatch, boucle agentique, workflows).
// Hors de `src/server/safety/` (verrouillé). Fail-closed : outil absent du registre ou d'un autre serveur, MCP externe opaque,
// connexion Composio dont la lecture seule n'est pas prouvée. Matrice des chemins : `paths.test.ts`.
import { getSetting, insertAuditEvent } from "../db.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import type { AuthoritativeContext } from "./broker.ts";

export const LAST_POINT_REFUSAL = "courtier obligatoire : écriture externe directe refusée, passer par une proposition broker.*";
const WRITE_CAPABILITIES: ReadonlySet<string> = new Set(["external_write", "monetary", "irreversible"]);
/** Connexions OAuth distantes Composio : aucun droit de lecture seule prouvé (§6.4, T-MCP-4). */
const UNPROVEN_READ_ONLY_SERVERS: ReadonlySet<string> = new Set(["github", "gmail"]);

/** `null` si l'appel peut partir, sinon le motif du refus (audité : identifiants seulement). */
export function externalWriteRefusal(server: string, tool: string, boundary: string, origin?: Pick<AuthoritativeContext, "kind">): string | null {
  // Propositions et statuts `broker.*` de l'adaptateur `broker` : aucun effet externe, seul le courtier exécute.
  if (server === "broker" && tool.startsWith("broker.")) return null;
  if (getSetting("broker.required_for_external_writes") !== "1" && origin?.kind !== "bot") return null;
  const entry = getEntry(tool);
  const write = server.startsWith("mcp:") || UNPROVEN_READ_ONLY_SERVERS.has(server) || !entry || entry.server_id !== server
    || entry.capabilities.some((capability) => WRITE_CAPABILITIES.has(capability));
  if (!write) return null;
  try { insertAuditEvent("broker.last_point.refused", "broker", { server, tool, boundary }); } catch { /* le refus ne dépend pas de l'audit */ }
  return LAST_POINT_REFUSAL;
}
