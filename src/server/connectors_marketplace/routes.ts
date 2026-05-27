import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { MARKETPLACE, isApiKeyOrphan, WIRED_API_KEY_ADAPTERS } from "./catalog.ts";
import { listAll as listAllTools } from "../mcp/gateway/tools_registry.ts";
import { listMcpExternalServers, upsertMcpExternalServer, setMcpExternalServerStatus } from "../mcp/external/registry_table.ts";
import { discoverTools } from "../mcp/external/discovery.ts";
import { listCredentialsForUser, storeCredential, getCredentialValue } from "../mcp/gateway/credentials.ts";
import { getAdapter } from "../mcp/gateway/gateway.ts";
import { _invalidateAgencyCache } from "../connectors/prompt.ts";
import { getSetting, db } from "../db.ts";

// Mapping service_name (marketplace id) → env var name attendue par
// l'adapter built-in. Permet d'activer l'adapter live après install via
// l'UI sans nécessiter un restart serveur.
// browser_agent reste hors mapping : nécessite 2 secrets, UI install ne
// gère que 1 champ → marqué coming_soon en attendant un form 2-champs.
const ADAPTER_ENV_VAR: Record<string, string> = {
  e2b_sandbox: "E2B_API_KEY",
  higgsfield: "HIGGSFIELD_API_KEY",
  tavily: "TAVILY_API_KEY",
  perplexity: "PERPLEXITY_API_KEY",
};

// PR-AUDIT-PRO P0.3 — Sanity check au boot : WIRED_API_KEY_ADAPTERS (catalog)
// et ADAPTER_ENV_VAR (routes) doivent matcher exactement. Sinon une carte
// peut être "non orpheline" dans le catalog mais sans env var → install qui
// crashe. Throw au boot évite la divergence silencieuse.
{
  const wiredSet = WIRED_API_KEY_ADAPTERS;
  const envSet = new Set(Object.keys(ADAPTER_ENV_VAR));
  const onlyWired = [...wiredSet].filter((id) => !envSet.has(id));
  const onlyEnv = [...envSet].filter((id) => !wiredSet.has(id));
  if (onlyWired.length > 0 || onlyEnv.length > 0) {
    throw new Error(
      `[marketplace] catalog WIRED_API_KEY_ADAPTERS et routes ADAPTER_ENV_VAR ` +
      `désynchronisés. Dans catalog seulement: [${onlyWired.join(", ")}]. ` +
      `Dans routes seulement: [${onlyEnv.join(", ")}].`,
    );
  }
}

/**
 * Active un adapter built-in après stockage de sa credential via l'UI :
 * 1) Met l'env var en mémoire (process actuel uniquement, pas persistée)
 * 2) Appelle adapter.connect() qui valide la clé et met
 *    tools_registry.install_status = "ready" pour tous les tools du server.
 * 3) Invalide l'agencyCache pour que le council voie le tool au prochain prompt.
 */
async function activateBuiltinAdapter(serviceName: string, userId: string): Promise<{ ok: boolean; error?: string }> {
  const envVar = ADAPTER_ENV_VAR[serviceName];
  if (!envVar) return { ok: true }; // pas un adapter built-in concerné, no-op
  const key = getCredentialValue(userId, serviceName, "api_key");
  if (!key) return { ok: false, error: "credential not found after store" };
  process.env[envVar] = key;
  const adapter = getAdapter(serviceName as Parameters<typeof getAdapter>[0]);
  if (!adapter) return { ok: false, error: `no adapter registered for ${serviceName}` };
  const res = await adapter.connect({ [envVar]: key });
  if (!res.ok) return { ok: false, error: res.error ?? "adapter connect failed" };
  // L'adapter met lui-même tools_registry à "ready" dans son connect() pour
  // les tools partageant ce server_id. Belt-and-suspenders : on force ici aussi.
  try {
    db.prepare("UPDATE tools_registry SET install_status = 'ready' WHERE server_id = ?").run(serviceName);
  } catch { /* ignore */ }
  _invalidateAgencyCache();
  return { ok: true };
}

// Fix cross-audit Codex : marketplace contournait le gate stdio v0.96 et
// marquait install_status="ready" sans discovery. Helpers ré-injectés ici.
function settingBool(key: string, def: boolean): boolean {
  const s = getSetting(key);
  if (s === null) return def;
  return s === "1" || s === "true";
}

// Helper to get userId from request
function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerMarketplaceRoutes(app: FastifyInstance): void {
  app.get("/api/connectors/marketplace", async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = userIdFromReq(req);
    const [allTools, mcpServers, credentials] = await Promise.all([
      listAllTools(),
      listMcpExternalServers(),
      listCredentialsForUser(userId)
    ]);

    const marketplaceWithStatus = MARKETPLACE.map(entry => {
      // Check if installed via tools_registry
      const tools = allTools.filter(t => t.server_id === entry.id || t.tool_id.startsWith(entry.id + "."));
      const isInstalled = tools.some(t => t.install_status === "ready");
      
      // Check if MCP server exists
      const mcpServer = mcpServers.find(s => s.id === entry.id || s.name.toLowerCase() === entry.name.toLowerCase());
      const mcpStatus = mcpServer?.install_status || "not_installed";

      // Check if credentials exist
      const hasCreds = credentials.some(c => c.service_name === entry.id);

      // v0.97.2 PR-MARKETPLACE-TRUTH : le flag status_already_native ne bypass
      // plus le check. tools_registry (alimenté par les 2 bootstraps avec vérif
      // creds réelle) est la seule source de vérité. Une carte "ready" implique
      // un tool concrètement appelable, pas juste un slot vide dans le catalog.
      // PR-AUDIT-PRO P0.3 — Carte api_key orpheline (pas d'adapter wired) =
      // disabled comme coming_soon explicite, pour éviter le faux positif UI
      // où la cred est stockée mais aucun tool n'apparaît dans le council.
      const isOrphan = isApiKeyOrphan(entry);

      let status: "ready" | "pending" | "not_installed" | "disabled" = "not_installed";
      if (entry.coming_soon || isOrphan) {
        status = "disabled";
      } else if (isInstalled || mcpStatus === "ready" || (entry.auth_type === "api_key" && hasCreds)) {
        status = "ready";
      } else if (mcpStatus === "pending") {
        status = "pending";
      }

      // PR-AUDIT-PRO P0.3 — Si la carte est orpheline (api_key sans adapter
      // wired), on enrichit les notes pour expliquer pourquoi elle est
      // disabled. Le note custom de catalog.ts a priorité s'il existe.
      const notes = isOrphan && !entry.notes
        ? "Adapter pas encore implémenté côté boby. La cred peut être stockée mais aucun tool ne sera exposé tant que l'adapter n'est pas wired (voir WIRED_API_KEY_ADAPTERS dans catalog.ts)."
        : entry.notes;

      return {
        ...entry,
        notes,
        status,
        installed_mcp_id: mcpServer?.id
      };
    });

    return reply.send({ ok: true, marketplace: marketplaceWithStatus });
  });

  app.post("/api/connectors/marketplace/install/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const entry = MARKETPLACE.find(e => e.id === id);
    if (!entry) return reply.code(404).send({ ok: false, error: "Connector not found" });

    if (entry.coming_soon) {
      return reply.code(409).send({
        ok: false,
        error: "coming_soon",
        message: entry.notes || "Connecteur pas encore wired. Reviens plus tard.",
      });
    }

    // PR-AUDIT-PRO P0.3 — Mêmes 409 qu'un coming_soon explicite pour les
    // cartes api_key orphelines (defense in depth : si l'UI affiche disabled
    // mais qu'un client API tape directement le POST, on refuse aussi).
    if (isApiKeyOrphan(entry)) {
      return reply.code(409).send({
        ok: false,
        error: "orphan_api_key_card",
        message:
          "Carte api_key sans adapter wired côté boby. La cred ne serait pas " +
          "consommée. Ajoute l'id dans WIRED_API_KEY_ADAPTERS (catalog.ts) + " +
          "ADAPTER_ENV_VAR (routes.ts) + écris l'adapter dans gateway/adapters/ avant.",
      });
    }

    const userId = userIdFromReq(req);
    const body = (req.body ?? {}) as { api_key?: string; mcp_url?: string };

    try {
      if (entry.auth_type === "api_key" && body.api_key) {
        storeCredential({
          user_id: userId,
          service_name: entry.id,
          field_name: "api_key",
          value: body.api_key
        });
        const activation = await activateBuiltinAdapter(entry.id, userId);
        if (!activation.ok) {
          // Cred est stockée, mais l'adapter n'a pas pu valider. Le tool
          // reste pending. On informe le user au lieu de prétendre que
          // tout marche.
          return reply.send({
            ok: true,
            message: "Credentials saved, adapter activation failed",
            adapter_error: activation.error,
          });
        }
        return reply.send({ ok: true, message: "Credentials saved and adapter activated" });
      }

      if (entry.auth_type === "mcp_url") {
        const mcpUrl = body.mcp_url || entry.mcp_url;
        if (!mcpUrl) return reply.code(400).send({ ok: false, error: "MCP URL required" });

        const transport = entry.mcp_transport || "http";

        // Fix cross-audit Codex : 1) gate stdio opt-in v0.96 réutilisé,
        // 2) install_status="pending" puis discovery → tools réellement enregistrés,
        // 3) status passé à "ready" seulement après discovery réussie.
        if (transport === "stdio" && !settingBool("mcp.external.add_stdio_enabled", false)) {
          return reply.code(403).send({
            ok: false,
            error:
              "transport=stdio désactivé par défaut (RCE gate v0.96). Active mcp.external.add_stdio_enabled=1.",
          });
        }
        if (!settingBool("mcp.external.routes.enabled", true)) {
          return reply.code(503).send({ ok: false, error: "mcp.external.routes.enabled=false" });
        }

        const server = upsertMcpExternalServer({
          id: entry.id,
          name: entry.name,
          transport,
          endpoint: mcpUrl,
          install_status: "pending",
        });
        try {
          const discovery = await discoverTools(server.id as `mcp:${string}`);
          return reply.send({
            ok: true,
            message: "MCP server installed",
            tools_installed: discovery.tools_count,
          });
        } catch (err) {
          setMcpExternalServerStatus(server.id as `mcp:${string}`, "failed", { touchLastSeen: true });
          // v0.97.2 fix : on renvoie 200 + ok:false pour éviter que Cloudflare
          // wrap notre 502 avec sa propre page HTML (le frontend voyait alors
          // "Réponse non-JSON HTTP 502" au lieu du vrai message d'erreur).
          return reply.send({
            ok: false,
            error: `discovery failed: ${(err as Error).message}`,
            server_id: server.id,
          });
        }
      }

      return reply.send({ ok: true, message: "No action required for this connector type" });
    } catch (err) {
      // Idem : 200 + ok:false pour bypass le wrapping CF des 5xx.
      return reply.send({ ok: false, error: (err as Error).message });
    }
  });

  app.get("/api/connectors/marketplace/:id/status", async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const entry = MARKETPLACE.find(e => e.id === id);
    if (!entry) return reply.code(404).send({ ok: false, error: "Connector not found" });
    return reply.send({ ok: true, connector: entry });
  });
}
