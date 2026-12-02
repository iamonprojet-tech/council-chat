import React, { useEffect, useRef, useState } from "react";
import { api } from "../lib/api.ts";
import type { McpServer, ToolRegistryItem } from "../lib/types.ts";
import { mcpStatusBadge } from "../lib/mcp_status.ts";
import { errorMessage, formatApiError, friendlyServiceError, isApiOk } from "../lib/api_error.ts";
import {
  mcpEndpointRejectedReason,
  mcpTransportAllowed,
  readConnectorList,
  serviceReadyForDisplay,
} from "../lib/mcp_admin_honesty.ts";
import { isLegacyFieldRequired, legacyCredentialFields, serverManagedServiceNote } from "../lib/legacy_credential_fields.ts";
import { ADD_SERVICE_PREFILL, connectService, openAuthorizePage, waitForConnection } from "../lib/connect_service.ts";
import { AppDialog } from "./AppDialog.tsx";
import { useModelStore } from "../store/modelStore.ts";
import {
  Plus,
  RefreshCw,
  Trash2,
  Play,
  ChevronDown,
  ChevronRight,
  Settings,
  ShieldCheck,
  ShieldAlert,
  Server,
  Key,
  KeyRound,
  Wrench,
  CheckCircle2,
  XCircle
} from "lucide-react";

// B5 — libellés de service propres (sans snake_case). Fallback = prettify.
const SERVICE_LABELS: Record<string, string> = {
  browser_agent: "Navigateur autonome",
  sp_api: "Amazon SP-API",
  e2b: "E2B",
  e2b_sandbox: "Sandbox E2B",
  boby_local: "Boby (local)",
  gh: "GitHub CLI",
  github: "GitHub",
  gmail: "Gmail",
  npm: "npm",
  aws: "AWS",
  media: "Média",
  filesystem: "Système de fichiers",
  git: "Git",
  tavily: "Tavily",
  perplexity: "Perplexity",
  higgsfield: "Higgsfield",
  playwright: "Playwright",
  linear: "Linear",
  notion: "Notion",
  pennylane: "Pennylane",
  shopify: "Shopify",
  slack: "Slack",
  stripe: "Stripe",
  supabase: "Supabase",
  indy: "Indy",
  telegram: "Telegram",
};

function prettifyService(id: string): string {
  return id
    .split(/[_\-.]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function serviceLabel(id: string): string {
  return SERVICE_LABELS[id] ?? prettifyService(id);
}

interface ServiceGroup {
  id: string;
  label: string;
  tools: ToolRegistryItem[];
  allReady: boolean;
}

// B6 — regroupe les outils du registry par SERVICE (server_id) : une carte
// par service listant ses outils, au lieu d'une carte répétée par outil.
function groupByService(tools: ToolRegistryItem[]): ServiceGroup[] {
  const map = new Map<string, ToolRegistryItem[]>();
  for (const t of tools) {
    const arr = map.get(t.server_id) ?? [];
    arr.push(t);
    map.set(t.server_id, arr);
  }
  return [...map.entries()]
    .map(([id, list]) => ({
      id,
      label: serviceLabel(id),
      tools: list,
      allReady: serviceReadyForDisplay(list, {
        credentialOnly: list.some((t) => t.credential_only),
        verified: list.every((t) => t.verified === true),
      }),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "fr"));
}

/** Le site seulement : l'adresse complète d'un service peut valoir un mot de passe. */
/** Mode Simple : un nom technique (com.exemple/mcp) se lit mieux comme l'adresse du site. */
const shownServerName = (name: string, endpoint: string, expert: boolean): string =>
  !expert && /^\S*[./]\S*$/.test(name) ? endpointHost(endpoint) : name;

function endpointHost(endpoint: string): string {
  try { return new URL(endpoint).host; } catch { return "adresse enregistrée"; }
}

export function ConnectorsAdmin(): React.ReactElement {
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [legacyTools, setLegacyTools] = useState<ToolRegistryItem[]>([]);
  // Mode Simple : les services réglables seulement ; ceux de l'installation n'y sont qu'un mur de texte.
  const expert = useModelStore((st) => st.expert);
  const allServices = groupByService(legacyTools);
  const shownServices = expert ? allServices : allServices.filter((svc) => serverManagedServiceNote(svc.id) === null);
  const hiddenServices = allServices.length - shownServices.length;
  const [mcpListError, setMcpListError] = useState<string | null>(null);
  const [toolsListError, setToolsListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [showConfigLegacy, setShowConfigLegacy] = useState<string | null>(null);
  const [expandedServer, setExpandedServer] = useState<string | null>(null);

  // Form states — HTTP only : le serveur refuse stdio et les adresses locales, dans tous les cas.
  const [newMcp, setNewMcp] = useState({ name: "", transport: "http" as const, endpoint: "", auth_token: "" });
  // Venu du Catalogue pour un service à clé : la boîte s'ouvre avec son adresse déjà collée.
  useEffect(() => {
    try {
      const url = sessionStorage.getItem(ADD_SERVICE_PREFILL);
      if (!url) return;
      sessionStorage.removeItem(ADD_SERVICE_PREFILL);
      setNewMcp((m) => ({ ...m, endpoint: url }));
      setShowAddMcp(true);
    } catch { /* stockage indisponible : on ouvre simplement l'écran */ }
  }, []);
  const [addMcpError, setAddMcpError] = useState<string | null>(null);
  // Connexion par la page du service : adresse à ouvrir pendant qu'on attend le retour.
  const [authWait, setAuthWait] = useState<string | null>(null);
  const authCancelled = useRef(false);
  // Ce que l'adresse collée demande (page de connexion, clé…) : change le bouton et l'aide.
  const [probeMode, setProbeMode] = useState<string | null>(null);
  useEffect(() => {
    setProbeMode(null);
    const url = newMcp.endpoint.trim();
    if (!showAddMcp || !/^https:\/\/[^\s/]+/i.test(url)) return;
    const timer = setTimeout(() => {
      api.probeMcpServer(url).then((r) => setProbeMode(r.mode ?? null)).catch(() => setProbeMode(null));
    }, 600);
    return () => clearTimeout(timer);
  }, [newMcp.endpoint, showAddMcp]);
  const needsLogin = probeMode === "oauth" && !newMcp.auth_token.trim();
  const [legacyFields, setLegacyFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<React.ReactNode>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [probingServers, setProbingServers] = useState<Set<string>>(() => new Set());

  const markServerProbing = (id: string, probing: boolean) => {
    setProbingServers((current) => {
      const next = new Set(current);
      if (probing) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const failClosedMcpCache = () => {
    setMcpServers((current) => current.map((server): McpServer => ({
      ...server,
      install_status: server.install_status === "ready" ? "pending" : server.install_status,
      runtime_ready: false,
      tools_count: 0,
      tools: [],
    })));
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      // Fix cross-audit Codex : on récupère TOUS les tools du registry,
      // pas seulement pending — sinon les ready (configurés) disparaissent
      // de la liste. L'UI filtre côté client si besoin.
      // allSettled : un fetch en échec ne doit pas vider l'autre liste
      // (un 404 sur le registry masquait les serveurs MCP pourtant chargés).
      const [mcpRes, allRes] = await Promise.allSettled([
        api.listMcpServers(),
        api.listTools()
      ]);
      if (mcpRes.status === "rejected") {
        failClosedMcpCache();
        setMcpListError(formatApiError("Liste MCP", { error: String(mcpRes.reason) }));
      } else {
        const parsed = readConnectorList(mcpRes.value, "servers", "Liste MCP");
        if (parsed.error !== null) {
          failClosedMcpCache();
          setMcpListError(parsed.error);
        } else {
          setMcpListError(null);
          setMcpServers(parsed.items);
        }
      }
      if (allRes.status === "rejected") {
        setToolsListError(formatApiError("Liste des clés API", { error: String(allRes.reason) }));
      } else {
        const parsed = readConnectorList(allRes.value, "tools", "Liste des clés API");
        if (parsed.error !== null) setToolsListError(parsed.error);
        else {
          setToolsListError(null);
          setLegacyTools(parsed.items);
        }
      }
    } catch (e) {
      failClosedMcpCache();
      const msg = formatApiError("Chargement des connecteurs", { error: errorMessage(e) });
      setMcpListError(msg);
      setToolsListError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleAddMcp = async () => {
    setAddMcpError(null);
    if (!mcpTransportAllowed(newMcp.transport)) {
      setAddMcpError("Seule une adresse web est acceptée.");
      return;
    }
    const rejected = mcpEndpointRejectedReason(newMcp.endpoint);
    if (rejected) {
      setAddMcpError(rejected);
      return;
    }
    setBusy(true);
    try {
      const out = await connectService(newMcp.name, newMcp.endpoint, newMcp.auth_token);
      if (out.kind === "error") {
        setAddMcpError(out.message);
        return;
      }
      if (out.kind === "key") {
        setAddMcpError("Ce service demande une clé d'accès. Collez-la dans le champ ci-dessous, puis cliquez sur Ajouter.");
        return;
      }
      if (out.kind === "authorize") {
        authCancelled.current = false;
        setAuthWait(out.url);
        openAuthorizePage(out.url);
        setBusy(false);
        const end = await waitForConnection(out.serverId, () => authCancelled.current);
        if (authCancelled.current) return;
        setAuthWait(null);
        if (end === "ready") {
          setShowAddMcp(false);
          setNewMcp({ name: "", transport: "http", endpoint: "", auth_token: "" });
        } else {
          setAddMcpError("La connexion n'a pas abouti. Cliquez sur « Connecter » pour recommencer.");
        }
        fetchData();
        return;
      }
      setShowAddMcp(false);
      setNewMcp({ name: "", transport: "http", endpoint: "", auth_token: "" });
      fetchData();
    } catch (e) {
      setAddMcpError(formatApiError("Ajout du serveur MCP", { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const handleTestMcp = async (id: string) => {
    markServerProbing(id, true);
    try {
      const res = await api.testMcpServer(id);
      const n = res.tools_count ?? 0;
      if (res.ok && n > 0) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
            Test réussi : {n} outil(s)
            {typeof res.elapsed_ms === "number" ? ` en ${(res.elapsed_ms / 1000).toFixed(1)} s` : ""}
          </span>,
        );
      } else if (res.ok) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            Aucun outil trouvé : ce serveur n'est pas utilisable pour l'instant
          </span>,
        );
      } else {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            {formatApiError(`Test du serveur ${id}`, res)}
          </span>,
        );
      }
      await fetchData();
    } catch (e) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Test du serveur ${id}`, { error: errorMessage(e) })}
        </span>,
      );
    } finally {
      markServerProbing(id, false);
    }
  };

  const handleRefreshMcp = async (id: string): Promise<boolean> => {
    markServerProbing(id, true);
    try {
      const res = await api.refreshMcpTools(id);
      if (!isApiOk(res)) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            {formatApiError(`Actualisation de ${id}`, res)}
          </span>,
        );
        await fetchData();
        return false;
      }
      const toolsCount = res.discovery?.tools_count ?? 0;
      setToast(
        <span className="inline-flex items-center gap-1.5">
          {toolsCount > 0
            ? <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
            : <XCircle size={14} style={{ color: "var(--danger)" }} />}
          {toolsCount > 0
            ? `Actualisation vérifiée : ${toolsCount} outil(s)`
            : "Aucun outil trouvé : ce serveur n'est pas utilisable pour l'instant"}
        </span>,
      );
      await fetchData();
      return toolsCount > 0;
    } catch (e) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Actualisation de ${id}`, { error: errorMessage(e) })}
        </span>,
      );
      return false;
    } finally {
      markServerProbing(id, false);
    }
  };

  // P1 #24 — remédiation en un clic : on teste, et si le serveur répond on
  // redécouvre ses outils dans la foulée. Sans ça, un serveur en échec restait
  // affiché « FAILED » sans issue.
  const handleReconnectMcp = async (id: string) => {
    try {
      const res = await api.testMcpServer(id);
      if (!res.ok || (res.tools_count ?? 0) === 0) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            {!res.ok
              ? formatApiError(`Reconnexion de ${id}`, res)
              : "Aucun outil trouvé : ce serveur n'est pas utilisable pour l'instant"}
          </span>,
        );
        fetchData();
        return;
      }
      const refreshed = await handleRefreshMcp(id);
      if (!refreshed) return;
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
          {id} reconnecté : {res.tools_count} outil(s)
        </span>,
      );
    } catch (e) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Reconnexion de ${id}`, { error: errorMessage(e) })}
        </span>,
      );
    }
  };

  const handleDeleteMcp = async (id: string) => {
    try {
      const res = await api.deleteMcpServer(id);
      if (!isApiOk(res)) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            {formatApiError(`Suppression de ${id}`, res)}
          </span>,
        );
        return;
      }
      setDeleteTarget(null);
      fetchData();
    } catch (e) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Suppression de ${id}`, { error: errorMessage(e) })}
        </span>,
      );
    }
  };

  const handleConfigLegacy = async (serviceName: string) => {
    const fields = legacyCredentialFields(serviceName);
    for (const field of fields) {
      if (isLegacyFieldRequired(field) && !(legacyFields[field.name] ?? "").trim()) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            Champ requis : {field.label}
          </span>,
        );
        return;
      }
    }
    setBusy(true);
    try {
      for (const field of fields) {
        const value = (legacyFields[field.name] ?? "").trim();
        if (!value) continue;
        const res = await api.setToolCredential(serviceName, field.name, value);
        if (!isApiOk(res)) {
          setToast(
            <span className="inline-flex items-center gap-1.5">
              <XCircle size={14} style={{ color: "var(--danger)" }} />
              {formatApiError(`Enregistrement de ${field.name} (${serviceName})`, res)}
            </span>,
          );
          return;
        }
      }
      setShowConfigLegacy(null);
      setLegacyFields({});
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 size={14} style={{ color: "var(--fg-muted)" }} />
          Identifiants enregistrés. Le service n'est pas prêt : le stockage ne suffit pas.
        </span>,
      );
      fetchData();
    } catch (e) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Enregistrement ${serviceName}`, { error: errorMessage(e) })}
        </span>,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeCredentials = async (serviceName: string) => {
    setBusy(true);
    try {
      const res = await api.deleteToolCredentials(serviceName);
      if (!isApiOk(res)) {
        setToast(
          <span className="inline-flex items-center gap-1.5">
            <XCircle size={14} style={{ color: "var(--danger)" }} />
            {formatApiError(`Révocation ${serviceName}`, res)}
          </span>,
        );
        return;
      }
      setRevokeTarget(null);
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 size={14} style={{ color: "var(--fg-muted)" }} />
          Identifiants supprimés. Le service n'est plus connecté.
        </span>,
      );
      await fetchData();
    } catch (e) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Révocation ${serviceName}`, { error: errorMessage(e) })}
        </span>,
      );
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-8! text-muted">Chargement des connecteurs...</div>;

  return (
    <div className="connectors-admin p-6! max-w-6xl mx-auto space-y-8 overflow-y-auto h-full">
      {toast && (
        <div
          className="bg-accent/10 border border-accent/30 rounded-xl px-4! py-2! text-sm text-text cursor-pointer"
          onClick={() => setToast(null)}
          title="Cliquer pour fermer"
          role="status"
          aria-live="polite"
        >
          {toast}
        </div>
      )}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 text-text">
            <Wrench className="text-accent" /> Services connectés
          </h1>
          <p className="text-muted text-sm">Les services extérieurs dont vos IA peuvent se servir, avec votre accord.</p>
        </div>
      </header>

      {/* SECTION A: MCP SERVERS */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Server className="text-accent" size={24} />
            <h2 className="text-xl font-bold">Services branchés</h2>
          </div>
          {(mcpListError || mcpServers.length > 0) && (
            <button
              className="btn btn--primary flex items-center gap-2"
              onClick={() => { setAddMcpError(null); setShowAddMcp(true); }}
            >
              <Plus size={16} /> Ajouter un service
            </button>
          )}
        </div>

        <div className="grid gap-4">
          {mcpListError && (
            <div
              className="border rounded-xl px-4! py-3! text-sm"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
              role="alert"
            >
              {mcpListError}
            </div>
          )}
          {!mcpListError && mcpServers.length === 0 && (
            <div
              className="border border-dashed border-border rounded-xl"
              style={{
                minHeight: "40vh",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                gap: "14px",
                padding: "40px 24px"
              }}
            >
              <Server size={32} style={{ color: "var(--fg-subtle)" }} strokeWidth={1.5} />
              <div style={{ maxWidth: "30rem", display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ fontWeight: 600, fontSize: "15px", color: "var(--fg)" }}>
                  Aucun service branché pour l'instant
                </div>
                <p style={{ fontSize: "13px", lineHeight: 1.55, color: "var(--fg-muted)", margin: 0 }}>
                  Cherchez un service dans le Catalogue, ou ajoutez-en un par son adresse : vos IA pourront s'en servir, avec votre accord.
                </p>
              </div>
              <button
                className="btn btn--primary flex items-center gap-2"
                style={{ marginTop: "2px" }}
                onClick={() => { setAddMcpError(null); setShowAddMcp(true); }}
              >
                <Plus size={16} /> Ajouter un premier service
              </button>
            </div>
          )}
          {mcpServers.map(server => {
            const probing = probingServers.has(server.id);
            const displayedServer = probing
              ? { ...server, install_status: "pending" as const, tools_count: 0, runtime_ready: false }
              : server;
            return (
            <div key={server.id} className="mcp-admin-card bg-panel rounded-xl border border-border overflow-hidden">
              <div className="mcp-admin-card__head p-4! flex items-center justify-between">
                <div className="mcp-admin-card__identity flex items-center gap-4">
                  <button
                    onClick={() => setExpandedServer(expandedServer === server.id ? null : server.id)}
                    className="text-muted hover:text-text"
                    aria-label={`${expandedServer === server.id ? "Masquer" : "Afficher"} les outils de ${server.name}`}
                    aria-expanded={expandedServer === server.id}
                  >
                    {expandedServer === server.id ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                  </button>
                  <div className="mcp-admin-card__summary">
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{shownServerName(server.name, server.endpoint, expert)}</span>
                      {(() => {
                        const badge = mcpStatusBadge(displayedServer);
                        return (
                          <span
                            className={`px-2! py-0.5! rounded text-[10px] font-bold uppercase ${badge.className}`}
                            title={badge.title}
                          >
                            {badge.label}
                          </span>
                        );
                      })()}
                    </div>
                    <div className="text-xs text-muted">{endpointHost(server.endpoint)}</div>
                    {probing && (
                      <div className="text-xs text-muted mt-1!">Vérification en cours</div>
                    )}
                    {!probing && mcpStatusBadge(displayedServer).hint && (
                      <div className="text-xs text-muted mt-1!">{mcpStatusBadge(displayedServer).hint}</div>
                    )}
                    {/* La cause du dernier échec, sans quoi « FAILED » ne dit
                        rien d'exploitable (P1 #24). */}
                    {server.last_error && (
                      <div className="text-xs mt-1!" style={{ color: "var(--danger)" }}>
                        Dernière erreur : {expert ? server.last_error : friendlyServiceError(server.last_error)}
                      </div>
                    )}
                    {server.adapter_error && (
                      <div className="text-xs mt-1!" style={{ color: "var(--danger)" }}>
                        Adapter : {server.adapter_error}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mcp-admin-card__meta flex items-center gap-6">
                  <div className="text-right">
                    <div className="text-sm font-bold">{displayedServer.tools_count}</div>
                    <div className="text-[10px] uppercase text-muted tracking-wider">Outils</div>
                  </div>
                  <div className="mcp-admin-card__actions flex gap-2">
                    <button disabled={probing} className="btn btn--sm flex items-center gap-1" onClick={() => handleTestMcp(server.id)}>
                      <Play size={12} /> Test
                    </button>
                    <button disabled={probing} className="btn btn--sm flex items-center gap-1" onClick={() => handleRefreshMcp(server.id)}>
                      <RefreshCw size={12} /> Actualiser
                    </button>
                    {/* P1 #24 — un connecteur en panne n'offrait AUCUNE action
                        de remédiation. « Reconnecter » rejoue le test puis, s'il
                        passe, redécouvre les outils. */}
                    {(server.install_status === "failed" || server.install_status === "pending") && (
                      <button
                        className="btn btn--sm btn--primary flex items-center gap-1"
                        onClick={() => void handleReconnectMcp(server.id)}
                      >
                        <RefreshCw size={12} /> Reconnecter
                      </button>
                    )}
                    <button
                      className="btn btn--sm btn--ghost text-red hover:bg-red/10"
                      onClick={() => setDeleteTarget(server.id)}
                      aria-label={`Supprimer le serveur ${server.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>

              {expandedServer === server.id && !probing && server.tools && (
                <div className="bg-cc-bg-deep border-t border-border p-4! space-y-2">
                  <h4 className="text-[10px] uppercase font-bold text-muted tracking-widest">Outils découverts</h4>
                  <div className="mcp-admin-card__tools grid grid-cols-2 gap-2">
                    {server.tools.map(tool => (
                      <div key={tool.name} className="p-2! bg-panel-2 rounded border border-border-soft">
                        <div className="font-bold text-xs">{tool.name}</div>
                        <div className="text-[10px] text-muted-dim line-clamp-1">{tool.description}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            );
          })}
        </div>
      </section>

      {/* SECTION B: LEGACY API KEYS */}
      <section className="space-y-4">
        <div className="flex items-center gap-3">
          <Key className="text-accent" size={24} />
          <h2 className="text-xl font-bold">Services à clé</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {toolsListError && (
            <div
              className="col-span-full border rounded-xl px-4! py-3! text-sm"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
              role="alert"
            >
              {toolsListError}
            </div>
          )}
          {!toolsListError && legacyTools.length === 0 && (
            <div
              className="col-span-full border border-dashed border-border rounded-xl"
              style={{
                minHeight: "40vh",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                gap: "14px",
                padding: "40px 24px"
              }}
            >
              <KeyRound size={32} style={{ color: "var(--fg-subtle)" }} strokeWidth={1.5} />
              <div style={{ maxWidth: "30rem", display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ fontWeight: 600, fontSize: "15px", color: "var(--fg)" }}>
                  Aucun service à régler
                </div>
                <p style={{ fontSize: "13px", lineHeight: 1.55, color: "var(--fg-muted)", margin: 0 }}>
                  Tous les services sont réglés, ou aucun n'attend de clé.
                </p>
              </div>
            </div>
          )}
          {/* B6 : une carte par SERVICE (groupé par server_id), pas une par outil. */}
          {hiddenServices > 0 && (
            <p className="col-span-full text-sm text-muted" role="note">
              {hiddenServices} autre{hiddenServices > 1 ? "s" : ""} service{hiddenServices > 1 ? "s" : ""} se règle{hiddenServices > 1 ? "nt" : ""} à l'installation de boby, pas depuis cet écran. Le mode Expert les montre.
            </p>
          )}
          {shownServices.map(svc => {
            const serverManagedNote = serverManagedServiceNote(svc.id);
            return (
            <div key={svc.id} className="bg-panel p-4! rounded-xl border border-border flex flex-col justify-between gap-3">
              <div className="min-w-0">
                <div className="flex justify-between items-start gap-2">
                  {/* B5 : libellé propre, jamais le server_id snake_case brut. */}
                  <div className="font-bold min-w-0 truncate" title={svc.label}>{svc.label}</div>
                  {svc.allReady ?
                    <ShieldCheck className="text-green shrink-0" size={20} /> :
                    <ShieldAlert className="text-amber shrink-0" size={20} />
                  }
                </div>
                <div className="text-[11px] text-muted-dim uppercase tracking-wider font-medium mt-0.5!">
                  {svc.tools.length} outil{svc.tools.length > 1 ? "s" : ""}
                </div>
                <ul className="mt-2! space-y-1">
                  {svc.tools.slice(0, 5).map(t => (
                    <li key={t.id} className="text-xs text-muted line-clamp-1" title={t.description}>
                      {t.description || t.id}
                    </li>
                  ))}
                  {svc.tools.length > 5 && (
                    <li className="text-xs text-muted-dim">+{svc.tools.length - 5} autres outils…</li>
                  )}
                </ul>
                {serverManagedNote && (
                  <div className="mt-3! rounded-lg border border-border-soft bg-panel-2 px-3! py-2! text-xs text-muted" role="note">
                    <strong className="text-text">Réglé à l'installation</strong><br />
                    {serverManagedNote}
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <button
                  className="btn btn--sm flex-1 flex items-center justify-center gap-2"
                  disabled={serverManagedNote !== null}
                  title={serverManagedNote ?? "Configurer les identifiants de ce service"}
                  onClick={() => {
                    if (serverManagedNote) return;
                    setShowConfigLegacy(svc.id);
                    setLegacyFields(Object.fromEntries(legacyCredentialFields(svc.id).map((f) => [f.name, ""])));
                  }}
                >
                  <Settings size={14} /> {serverManagedNote ? "Géré par le serveur" : "Configurer"}
                </button>
                <button
                  className="btn btn--sm btn--ghost"
                  disabled={serverManagedNote !== null}
                  title={serverManagedNote ?? "Tester la connexion auprès du fournisseur"}
                  onClick={async () => {
                    if (serverManagedNote) return;
                    try {
                      const res = await api.testToolService(svc.id);
                      if (res.ok && res.verified === true) {
                        setToast(
                          <span className="inline-flex items-center gap-1.5">
                            <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
                            {res.detail ?? "Sonde fournisseur vérifiée"}
                          </span>,
                        );
                      } else if (res.ok) {
                        setToast(
                          <span className="inline-flex items-center gap-1.5">
                            <XCircle size={14} style={{ color: "var(--danger)" }} />
                            Pas encore vérifié : {res.detail ?? "clé enregistrée, mais aucun vrai test du service"}
                          </span>,
                        );
                      } else {
                        const detail = res.error ?? res.detail ?? "test échoué";
                        const message = typeof res.httpStatus === "number" && res.httpStatus >= 400
                          ? formatApiError(`Test ${svc.label}`, { ...res, error: detail })
                          : `Erreur : ${detail}`;
                        setToast(
                          <span className="inline-flex items-center gap-1.5">
                            <XCircle size={14} style={{ color: "var(--danger)" }} />
                            {message}
                          </span>,
                        );
                      }
                    } catch (e) {
                      setToast(
                        <span className="inline-flex items-center gap-1.5">
                          <XCircle size={14} style={{ color: "var(--danger)" }} />
                          {formatApiError(`Test ${svc.id}`, { error: errorMessage(e) })}
                        </span>,
                      );
                    }
                  }}
                >
                  Tester
                </button>
                {!serverManagedNote && legacyCredentialFields(svc.id).length > 0 && (
                  <button
                    className="btn btn--sm btn--ghost text-red"
                    title="Révoquer tous les identifiants enregistrés pour ce service"
                    onClick={() => setRevokeTarget(svc.id)}
                  >
                    <Trash2 size={14} />
                    <span className="sr-only">Révoquer {svc.label}</span>
                  </button>
                )}
              </div>
            </div>
          );})}
        </div>
      </section>

      <AppDialog
        open={showAddMcp}
        title="Ajouter un service"
        description="Collez l'adresse du service. boby vérifie ses outils avant de le déclarer prêt, et vos IA demandent votre accord avant de s'en servir."
        confirmLabel={needsLogin ? "Connecter" : "Ajouter"}
        busy={busy}
        confirmDisabled={!newMcp.endpoint.trim() || authWait !== null}
        onCancel={() => { authCancelled.current = true; setAuthWait(null); setShowAddMcp(false); setAddMcpError(null); }}
        onConfirm={() => { void handleAddMcp(); }}
      >
        <div className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="mcp-service-name" className="text-xs font-bold text-muted uppercase">Nom</label>
                <input
                  id="mcp-service-name"
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2! text-sm"
                  value={newMcp.name}
                  onChange={e => setNewMcp({...newMcp, name: e.target.value})}
                  placeholder="Facultatif : le nom du site par défaut"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="mcp-service-endpoint" className="text-xs font-bold text-muted uppercase">Adresse du service</label>
                <input
                  id="mcp-service-endpoint"
                  data-dialog-autofocus
                  aria-describedby="mcp-service-address-help"
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2! text-sm"
                  value={newMcp.endpoint}
                  onChange={e => setNewMcp({...newMcp, endpoint: e.target.value})}
                  placeholder="https://mcp.example.com/mcp"
                  required
                />
                <p id="mcp-service-address-help" className="text-xs text-muted">Adresse web publique uniquement (pas localhost). Boby voit seul s'il est ouvert, s'il faut vous connecter ou s'il faut une clé.
                  {needsLogin && <strong className="text-text"> Ce service demande de se connecter : cliquez sur Connecter, une page du service s'ouvrira pour vous demander votre accord.</strong>}
                  {probeMode === "key" && !newMcp.auth_token.trim() && <strong className="text-text"> Ce service demande une clé d'accès : collez-la ci-dessous.</strong>}
                </p>
              </div>

              <div className="space-y-1">
                <label htmlFor="mcp-service-key" className="text-xs font-bold text-muted uppercase">Clé d'accès, si le service en donne une</label>
                <input
                  id="mcp-service-key"
                  type="password"
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2! text-sm"
                  value={newMcp.auth_token}
                  onChange={e => setNewMcp({...newMcp, auth_token: e.target.value})}
                  placeholder="Laissez vide si l'adresse suffit"
                />
              </div>

              {authWait && (
                <div className="text-sm text-muted" role="status">
                  En attente de votre accord sur la page du service, ouverte dans un autre onglet.{" "}
                  <a className="underline" href={authWait} target="_blank" rel="noopener noreferrer">Rouvrir la page de connexion</a>
                </div>
              )}
              {addMcpError && (
                <div className="text-sm" style={{ color: "var(--danger)" }} role="alert">
                  {addMcpError}
                </div>
              )}
        </div>
      </AppDialog>

      <AppDialog
        open={showConfigLegacy !== null}
        title={`Configurer ${showConfigLegacy ? serviceLabel(showConfigLegacy) : "le service"}`}
        description="Saisis les identifiants réels du service. Les enregistrer ne le rend pas prêt avant une sonde vérifiée."
        confirmLabel="Enregistrer"
        busy={busy}
        onCancel={() => { setShowConfigLegacy(null); setLegacyFields({}); }}
        onConfirm={() => { if (showConfigLegacy) void handleConfigLegacy(showConfigLegacy); }}
      >
        <div className="space-y-4">
              {showConfigLegacy && legacyCredentialFields(showConfigLegacy).map((field, idx) => (
                <div key={field.name} className="space-y-1">
                  <label className="text-xs font-bold text-muted uppercase">{field.label}</label>
                  <input
                    type="password"
                    data-dialog-autofocus={idx === 0 ? "true" : undefined}
                    className="w-full bg-cc-bg-deep border border-border rounded-lg p-2! text-sm"
                    value={legacyFields[field.name] ?? ""}
                    onChange={e => setLegacyFields({ ...legacyFields, [field.name]: e.target.value })}
                    placeholder={field.placeholder}
                    data-field={field.name}
                  />
                </div>
              ))}
        </div>
      </AppDialog>

      <AppDialog
        open={deleteTarget !== null}
        title="Supprimer ce service ?"
        description={deleteTarget ? `${serviceLabel(deleteTarget)} sera retiré de Boby. Cette action ne contacte aucun service externe.` : undefined}
        confirmLabel="Supprimer"
        danger
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => { if (deleteTarget) void handleDeleteMcp(deleteTarget); }}
      />
      <AppDialog
        open={revokeTarget !== null}
        title="Révoquer ces identifiants ?"
        description={revokeTarget
          ? `Les identifiants ${serviceLabel(revokeTarget)} seront supprimés de ce Mac et le service ne sera plus connecté. Le fournisseur n'est pas prévenu.`
          : undefined}
        confirmLabel="Révoquer"
        danger
        busy={busy}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => { if (revokeTarget) void handleRevokeCredentials(revokeTarget); }}
      />
    </div>
  );
}
