import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { MARKETPLACE, type MarketplaceEntry } from "./catalog.ts";
import { getIntegration } from "../integrations/catalog.ts";
import { listAll as listAllTools } from "../mcp/gateway/tools_registry.ts";
import { listMcpExternalServers, upsertMcpExternalServer, setMcpExternalServerStatus } from "../mcp/external/registry_table.ts";
import { discoverTools } from "../mcp/external/discovery.ts";
import { listCredentialsForUser, storeCredential, getCredentialValue } from "../mcp/gateway/credentials.ts";
import { getAdapter } from "../mcp/gateway/gateway.ts";
import { _invalidateAgencyCache } from "../connectors/prompt.ts";
import { marketplaceCardStatus, marketplaceRegistryToolsForCard } from "./marketplace_status.ts";
import { getServiceHonesty, markActivationOk, markCredentialOnly } from "../mcp/gateway/service_honesty.ts";
import { isMcpLastSeenFresh } from "../mcp/external/callable.ts";
import { mcpExternalDisabledError, mcpExternalRoutesEnabled } from "../mcp/external/kill_switch.ts";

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

function installUnavailable(entry: MarketplaceEntry): string | undefined {
  if (entry.coming_soon) return entry.notes || "Ce connecteur n'est pas encore raccordé.";
  if (entry.auth_type === "api_key" && !ADAPTER_ENV_VAR[entry.id]) {
    return "Ce connecteur n'est pas encore raccordé. Aucune clé ne sera demandée ni enregistrée.";
  }
  if (entry.auth_type === "mcp_url") {
    if (entry.mcp_transport === "stdio") return "Transport stdio indisponible : exécution hôte interdite, sandbox MCP requise.";
    if (!mcpExternalRoutesEnabled()) return mcpExternalDisabledError();
  }
  return undefined;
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
  if (!envVar) return { ok: false, error: "adapter non raccordé" };
  const key = getCredentialValue(userId, serviceName, "api_key");
  if (!key) return { ok: false, error: "credential not found after store" };
  process.env[envVar] = key;
  const adapter = getAdapter(serviceName as Parameters<typeof getAdapter>[0]);
  if (!adapter) return { ok: false, error: `no adapter registered for ${serviceName}` };
  const res = await adapter.connect({ [envVar]: key });
  if (!res.ok) return { ok: false, error: res.error ?? "adapter connect failed" };
  // connect() ≠ sonde fournisseur : on n'écrit pas install_status=ready ici.
  _invalidateAgencyCache();
  return { ok: true };
}

// Fix cross-audit Codex : marketplace contournait le gate stdio v0.96 et
// marquait install_status="ready" sans discovery. Helpers ré-injectés ici.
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
      const tools = marketplaceRegistryToolsForCard(
        allTools,
        entry.id,
        entry.auth_type === "mcp_url" ? "mcp" : "builtin",
      );
      const readyToolCount = tools.filter(t => t.install_status === "ready").length;
      const mcpServer = mcpServers.find(s => s.id === entry.id || s.name.toLowerCase() === entry.name.toLowerCase());
      const hasCreds = credentials.some((credential) =>
        credential.service_name === entry.id &&
        Boolean(getCredentialValue(userId, credential.service_name, credential.field_name)?.trim()),
      );
      const honesty = getServiceHonesty(userId, entry.id);
      const callableToolCount = tools.filter((t) => t.install_status === "ready").length;
      const mcpEnabled = mcpExternalRoutesEnabled();
      const unavailable = installUnavailable(entry);
      const status = marketplaceCardStatus({
        coming_soon: entry.coming_soon,
        auth_type: entry.auth_type,
        readyToolCount,
        mcpReady: mcpEnabled && mcpServer?.install_status === "ready",
        mcpToolsCount: mcpServer?.tools_count ?? 0,
        mcpStatus: mcpServer?.install_status,
        hasCreds,
        adapter_error: honesty.adapter_error,
        adapterMapped: Object.prototype.hasOwnProperty.call(ADAPTER_ENV_VAR, entry.id),
        nativeWired: false,
        credential_only: honesty.credential_only,
        verified: honesty.verified,
        proofFresh: honesty.proof_fresh,
        callableToolCount,
        lastSeenFresh: mcpEnabled && isMcpLastSeenFresh(mcpServer?.last_seen),
        mcpExternalEnabled: mcpEnabled,
      });

      return {
        ...entry,
        status: unavailable ? "disabled" : status,
        // Vrai seulement si la connexion se termine depuis l'écran : formulaire d'identifiants et
        // vrai test du fournisseur (intégrations « live »). Tout le reste est annoncé, pas branchable.
        connectable: !unavailable && getIntegration(entry.id)?.status === "live",
        install_unavailable: unavailable,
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

    const unavailable = installUnavailable(entry);
    if (unavailable) {
      const status = !entry.coming_soon && entry.auth_type === "mcp_url" ? 403 : 409;
      return reply.code(status).send({ ok: false, error: "installation_indisponible", message: unavailable });
    }

    const userId = userIdFromReq(req);
    const body = (req.body ?? {}) as { api_key?: string; mcp_url?: string };

    try {
      if (entry.auth_type === "api_key") {
        const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
        if (!apiKey) {
          return reply.code(400).send({ ok: false, error: "clé API requise" });
        }
        storeCredential({
          user_id: userId,
          service_name: entry.id,
          field_name: "api_key",
          value: apiKey
        });
        markCredentialOnly(userId, entry.id);
        const activation = await activateBuiltinAdapter(entry.id, userId);
        if (!activation.ok) {
          let activationError = activation.error;
          if (activationError === undefined || activationError === null) {
            activationError = "adapter activation failed";
          }
          markCredentialOnly(userId, entry.id, activationError);
          return reply.send({
            ok: false,
            error: activationError,
            adapter_error: activation.error,
            message: "Credentials saved, adapter activation failed",
          });
        }
        markActivationOk(userId, entry.id);
        return reply.send({ ok: true, message: "Credentials saved and adapter activated" });
      }

      if (entry.auth_type === "mcp_url") {
        const mcpUrl = body.mcp_url || entry.mcp_url;
        if (!mcpUrl) return reply.code(400).send({ ok: false, error: "MCP URL required" });

        const transport = entry.mcp_transport || "http";

        // Fix cross-audit Codex : 1) refus stdio jusqu'à sandbox dédiée,
        // 2) install_status="pending" puis discovery → tools réellement enregistrés,
        // 3) status passé à "ready" seulement après discovery réussie.
        if (transport === "stdio") {
          return reply.code(403).send({
            ok: false,
            error: "transport=stdio désactivé : exécution hôte interdite, sandbox MCP requise",
          });
        }
        if (!mcpExternalRoutesEnabled()) {
          return reply.code(503).send({ ok: false, error: mcpExternalDisabledError() });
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
          let tools_installed = discovery.tools_count;
          if (tools_installed === undefined || tools_installed === null) tools_installed = 0;
          const status = tools_installed > 0 ? "ready" : "pending";
          return reply.send({
            ok: tools_installed > 0,
            message: tools_installed > 0
              ? "MCP server installed"
              : "0 outil découvert — le connecteur reste PENDING. Vérifie l'endpoint MCP ou réessaie.",
            tools_installed,
            status,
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
            tools_installed: 0,
            status: "failed",
          });
        }
      }

      return reply.code(409).send({ ok: false, error: "configuration_separee", message: "Ce service se configure par sa méthode dédiée, indiquée dans le catalogue." });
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
