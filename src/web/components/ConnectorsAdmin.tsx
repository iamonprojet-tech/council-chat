import React, { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import type { McpServer, ToolRegistryItem } from "../lib/types.ts";
import { mcpStatusBadge } from "../lib/mcp_status.ts";
import { formatApiError, isApiOk } from "../lib/api_error.ts";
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
      allReady: list.every((t) => t.status === "ready"),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "fr"));
}

export function ConnectorsAdmin(): React.ReactElement {
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [legacyTools, setLegacyTools] = useState<ToolRegistryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [showConfigLegacy, setShowConfigLegacy] = useState<string | null>(null);
  const [expandedServer, setExpandedServer] = useState<string | null>(null);

  // Form states
  const [newMcp, setNewMcp] = useState({ name: "", transport: "http" as "http" | "stdio", endpoint: "", auth_token: "" });
  const [legacyValue, setLegacyValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<React.ReactNode>(null);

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
      if (mcpRes.status === "fulfilled") setMcpServers(mcpRes.value.servers || []);
      else console.error("Échec fetch serveurs MCP:", mcpRes.reason);
      if (allRes.status === "fulfilled") setLegacyTools(allRes.value.tools || []);
      else console.error("Échec fetch tools registry:", allRes.reason);
    } catch (e) {
      console.error("Failed to fetch connectors:", e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.addMcpServer(newMcp);
      if (res.ok) {
        setShowAddMcp(false);
        setNewMcp({ name: "", transport: "http", endpoint: "", auth_token: "" });
        fetchData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTestMcp = async (id: string) => {
    const res = await api.testMcpServer(id);
    setToast(
      res.ok ? (
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
          Test réussi : {res.tools_count ?? 0} outil(s)
          {typeof res.elapsed_ms === "number" ? ` en ${(res.elapsed_ms / 1000).toFixed(1)} s` : ""}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Test du serveur ${id}`, res)}
        </span>
      )
    );
    fetchData();
  };

  const handleRefreshMcp = async (id: string) => {
    const res = await api.refreshMcpTools(id);
    if (!isApiOk(res)) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Actualisation de ${id}`, res)}
        </span>,
      );
    }
    fetchData();
  };

  // P1 #24 — remédiation en un clic : on teste, et si le serveur répond on
  // redécouvre ses outils dans la foulée. Sans ça, un serveur en échec restait
  // affiché « FAILED » sans issue.
  const handleReconnectMcp = async (id: string) => {
    const res = await api.testMcpServer(id);
    if (!res.ok) {
      setToast(
        <span className="inline-flex items-center gap-1.5">
          <XCircle size={14} style={{ color: "var(--danger)" }} />
          {formatApiError(`Reconnexion de ${id}`, res)}
        </span>,
      );
      fetchData();
      return;
    }
    await handleRefreshMcp(id);
    setToast(
      <span className="inline-flex items-center gap-1.5">
        <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
        {id} reconnecté : {res.tools_count ?? 0} outil(s)
      </span>,
    );
  };

  const handleDeleteMcp = async (id: string) => {
    if (!confirm("Supprimer ce serveur MCP ?")) return;
    const res = await api.deleteMcpServer(id);
    if (res.ok) fetchData();
  };

  const handleConfigLegacy = async (serviceName: string) => {
    setBusy(true);
    try {
      const res = await api.setToolCredential(serviceName, "api_key", legacyValue);
      if (res.ok) {
        setShowConfigLegacy(null);
        setLegacyValue("");
        fetchData();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-8 text-muted">Chargement des connecteurs...</div>;

  return (
    <div className="connectors-admin p-6 max-w-6xl mx-auto space-y-8 overflow-y-auto h-full">
      {toast && (
        <div
          className="bg-accent/10 border border-accent/30 rounded-xl px-4 py-2 text-sm text-text cursor-pointer"
          onClick={() => setToast(null)}
          title="Cliquer pour fermer"
        >
          {toast}
        </div>
      )}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 text-text">
            <Wrench className="text-accent" /> Administration des connecteurs
          </h1>
          <p className="text-muted text-sm">Gère les serveurs MCP et les clés API connectés à ton conseil.</p>
        </div>
      </header>

      {/* SECTION A: MCP SERVERS */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Server className="text-accent" size={24} />
            <h2 className="text-xl font-bold">Serveurs MCP</h2>
          </div>
          <button
            className="btn btn--primary flex items-center gap-2"
            onClick={() => setShowAddMcp(true)}
          >
            <Plus size={16} /> Ajouter un serveur MCP
          </button>
        </div>

        <div className="grid gap-4">
          {mcpServers.length === 0 && (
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
                  Aucun serveur MCP configuré
                </div>
                <p style={{ fontSize: "13px", lineHeight: 1.55, color: "var(--fg-muted)", margin: 0 }}>
                  Ajoute un serveur MCP pour exposer ses outils à ton conseil.
                </p>
              </div>
              <button
                className="btn btn--primary flex items-center gap-2"
                style={{ marginTop: "2px" }}
                onClick={() => setShowAddMcp(true)}
              >
                <Plus size={16} /> Ajouter un serveur MCP
              </button>
            </div>
          )}
          {mcpServers.map(server => (
            <div key={server.id} className="bg-panel rounded-xl border border-border overflow-hidden">
              <div className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <button
                    onClick={() => setExpandedServer(expandedServer === server.id ? null : server.id)}
                    className="text-muted hover:text-text"
                  >
                    {expandedServer === server.id ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                  </button>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{server.name}</span>
                      {(() => {
                        const badge = mcpStatusBadge(server);
                        return (
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${badge.className}`}
                            title={badge.title}
                          >
                            {badge.label}
                          </span>
                        );
                      })()}
                    </div>
                    <div className="text-xs text-muted font-mono">{server.endpoint} ({server.transport})</div>
                    {mcpStatusBadge(server).hint && (
                      <div className="text-xs text-muted mt-1">{mcpStatusBadge(server).hint}</div>
                    )}
                    {/* La cause du dernier échec, sans quoi « FAILED » ne dit
                        rien d'exploitable (P1 #24). */}
                    {server.last_error && (
                      <div className="text-xs mt-1" style={{ color: "var(--danger)" }}>
                        Dernière erreur : {server.last_error}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-6">
                  <div className="text-right">
                    <div className="text-sm font-bold">{server.tools_count}</div>
                    <div className="text-[10px] uppercase text-muted tracking-wider">Outils</div>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn btn--sm flex items-center gap-1" onClick={() => handleTestMcp(server.id)}>
                      <Play size={12} /> Test
                    </button>
                    <button className="btn btn--sm flex items-center gap-1" onClick={() => handleRefreshMcp(server.id)}>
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
                    <button className="btn btn--sm btn--ghost text-red hover:bg-red/10" onClick={() => handleDeleteMcp(server.id)}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>

              {expandedServer === server.id && server.tools && (
                <div className="bg-cc-bg-deep border-t border-border p-4 space-y-2">
                  <h4 className="text-[10px] uppercase font-bold text-muted tracking-widest">Outils découverts</h4>
                  <div className="grid grid-cols-2 gap-2">
                    {server.tools.map(tool => (
                      <div key={tool.name} className="p-2 bg-panel-2 rounded border border-border-soft">
                        <div className="font-bold text-xs">{tool.name}</div>
                        <div className="text-[10px] text-muted-dim line-clamp-1">{tool.description}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* SECTION B: LEGACY API KEYS */}
      <section className="space-y-4">
        <div className="flex items-center gap-3">
          <Key className="text-accent" size={24} />
          <h2 className="text-xl font-bold">Clés API héritées</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {legacyTools.length === 0 && (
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
                  Aucune clé API héritée en attente
                </div>
                <p style={{ fontSize: "13px", lineHeight: 1.55, color: "var(--fg-muted)", margin: 0 }}>
                  Toutes les clés sont configurées, ou aucun service hérité n'est à raccorder.
                </p>
              </div>
            </div>
          )}
          {/* B6 : une carte par SERVICE (groupé par server_id), pas une par outil. */}
          {groupByService(legacyTools).map(svc => (
            <div key={svc.id} className="bg-panel p-4 rounded-xl border border-border flex flex-col justify-between gap-3">
              <div className="min-w-0">
                <div className="flex justify-between items-start gap-2">
                  {/* B5 : libellé propre, jamais le server_id snake_case brut. */}
                  <div className="font-bold min-w-0 truncate" title={svc.label}>{svc.label}</div>
                  {svc.allReady ?
                    <ShieldCheck className="text-green shrink-0" size={20} /> :
                    <ShieldAlert className="text-amber shrink-0" size={20} />
                  }
                </div>
                <div className="text-[11px] text-muted-dim uppercase tracking-wider font-medium mt-0.5">
                  {svc.tools.length} outil{svc.tools.length > 1 ? "s" : ""}
                </div>
                <ul className="mt-2 space-y-1">
                  {svc.tools.slice(0, 5).map(t => (
                    <li key={t.id} className="text-xs text-muted line-clamp-1" title={t.description}>
                      {t.description || t.id}
                    </li>
                  ))}
                  {svc.tools.length > 5 && (
                    <li className="text-xs text-muted-dim">+{svc.tools.length - 5} autres outils…</li>
                  )}
                </ul>
              </div>

              <div className="flex gap-2">
                <button
                  className="btn btn--sm flex-1 flex items-center justify-center gap-2"
                  onClick={() => setShowConfigLegacy(svc.id)}
                >
                  <Settings size={14} /> Configurer
                </button>
                <button
                  className="btn btn--sm btn--ghost"
                  onClick={async () => {
                    const res = await api.testToolService(svc.id);
                    setToast(
                      res.ok ? (
                        <span className="inline-flex items-center gap-1.5">
                          <CheckCircle2 size={14} style={{ color: "var(--success)" }} />
                          {/* On affiche CE QUI a été vérifié : hors intégration live, le
                              test ne prouve que la présence d'une clé lisible, pas que le
                              service répond. « Service opérationnel » était trompeur. */}
                          {res.detail ?? "Service opérationnel"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          <XCircle size={14} style={{ color: "var(--danger)" }} />
                          Erreur : {res.detail}
                        </span>
                      )
                    );
                  }}
                >
                  Tester
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* MODAL: ADD MCP */}
      {showAddMcp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-cc-bg-deep/80 backdrop-blur-sm">
          <div className="bg-panel border border-border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <form onSubmit={handleAddMcp} className="p-6 space-y-4">
              <h3 className="text-lg font-bold">Ajouter un serveur MCP</h3>

              <div className="space-y-1">
                <label className="text-xs font-bold text-muted uppercase">Nom</label>
                <input
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2 text-sm"
                  value={newMcp.name}
                  onChange={e => setNewMcp({...newMcp, name: e.target.value})}
                  placeholder="ex. Mon serveur"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-muted uppercase">Transport</label>
                <select
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2 text-sm"
                  value={newMcp.transport}
                  onChange={e => setNewMcp({...newMcp, transport: e.target.value as "http" | "stdio"})}
                >
                  <option value="http">HTTP</option>
                  <option value="stdio">Stdio</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-muted uppercase">Endpoint / Commande</label>
                <input
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2 text-sm"
                  value={newMcp.endpoint}
                  onChange={e => setNewMcp({...newMcp, endpoint: e.target.value})}
                  placeholder="http://localhost:3000/mcp ou npx @modelcontextprotocol/server-memory"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-muted uppercase">Token d'auth (optionnel)</label>
                <input
                  type="password"
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2 text-sm"
                  value={newMcp.auth_token}
                  onChange={e => setNewMcp({...newMcp, auth_token: e.target.value})}
                  placeholder="Bearer token..."
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button type="button" className="btn flex-1" onClick={() => setShowAddMcp(false)}>Annuler</button>
                <button type="submit" className="btn btn--primary flex-1" disabled={busy}>
                  {busy ? "Ajout…" : "Ajouter"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CONFIG LEGACY */}
      {showConfigLegacy && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-cc-bg-deep/80 backdrop-blur-sm">
          <div className="bg-panel border border-border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="p-6 space-y-4">
              <h3 className="text-lg font-bold">Configurer {showConfigLegacy}</h3>
              <p className="text-sm text-muted">Saisissez votre clé d'API pour activer ce service.</p>

              <div className="space-y-1">
                <label className="text-xs font-bold text-muted uppercase">Clé d'API / Token</label>
                <input
                  type="password"
                  autoFocus
                  className="w-full bg-cc-bg-deep border border-border rounded-lg p-2 text-sm"
                  value={legacyValue}
                  onChange={e => setLegacyValue(e.target.value)}
                  placeholder="sk-..."
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button className="btn flex-1" onClick={() => setShowConfigLegacy(null)}>Annuler</button>
                <button
                  className="btn btn--primary flex-1"
                  onClick={() => handleConfigLegacy(showConfigLegacy)}
                  disabled={busy || !legacyValue.trim()}
                >
                  {busy ? "Enregistrement..." : "Enregistrer"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
