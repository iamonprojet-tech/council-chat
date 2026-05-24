// PR74 — MCP Panel : toggle on/off par serveur, statut, scope viewer.
//
// Usage : intégré dans SettingsPanel ou CommandCenter selon UX choisi.
// Pour PR74, montré dans SettingsPanel sous une nouvelle section "MCP Servers".
//
// La conv courante est requise. Si pas de conv active, panel affiche
// "Sélectionner une conversation pour configurer ses MCP servers".

import React, { useEffect, useState, useCallback } from "react";

interface ToolSpec {
  name: string;
  description: string;
  requiredScopes: string[];
}

interface ServerStatus {
  id: string;
  connected: boolean;
  enabledForConv: boolean;
  grantedScopes: string[];
  tools: ToolSpec[];
  lastError?: string;
}

interface McpStatusResponse {
  ok: boolean;
  knownServers: string[];
  servers: ServerStatus[];
}

interface McpPanelProps {
  /** Conv id active (null si aucune). */
  conversationId: string | null;
}

// PR77 — Hints UI par serveur (titre court, affiché en tooltip sur le label).
const SERVER_HINTS: Record<string, string> = {
  playwright: "Browser headless Chromium · URL allowlist enforced · screenshots rotés à 50",
};

export function McpPanel({ conversationId }: McpPanelProps): React.ReactElement {
  const [status, setStatus] = useState<McpStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!conversationId) {
      setStatus(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/mcp/gateway/status?conversationId=${encodeURIComponent(conversationId)}`);
      if (!res.ok) {
        setError(`status HTTP ${res.status}`);
        return;
      }
      const json = (await res.json()) as McpStatusResponse;
      setStatus(json);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const toggleServer = async (server: string, enabled: boolean): Promise<void> => {
    if (!conversationId) return;
    await fetch("/api/mcp/gateway/state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId, server, enabled }),
    });
    await refresh();
  };

  const toggleScope = async (server: string, scope: string, granted: boolean): Promise<void> => {
    if (!conversationId || !status) return;
    const srv = status.servers.find((s) => s.id === server);
    if (!srv) return;
    const next = new Set(srv.grantedScopes);
    if (granted) next.add(scope);
    else next.delete(scope);
    await fetch("/api/mcp/gateway/state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId,
        server,
        grantedScopes: Array.from(next),
      }),
    });
    await refresh();
  };

  if (!conversationId) {
    return (
      <div className="mcp-panel mcp-panel--empty">
        <h3>MCP Servers</h3>
        <p>Sélectionne une conversation pour configurer ses MCP servers.</p>
      </div>
    );
  }

  if (loading && !status) return <div className="mcp-panel">Chargement…</div>;
  if (error) return <div className="mcp-panel mcp-panel--error">Erreur : {error}</div>;
  if (!status) return <div className="mcp-panel">—</div>;

  return (
    <div className="mcp-panel">
      <h3>MCP Servers <span className="muted">(conv {conversationId.slice(0, 8)}…)</span></h3>
      <p className="muted">
        Default : tous les serveurs sont <strong>désactivés</strong>. Activez seulement les serveurs et scopes nécessaires.
        Chaque appel passe par un safety hook obligatoire et est audit-logged.
      </p>
      <ul className="mcp-server-list">
        {status.servers.map((srv) => {
          const allScopes = Array.from(new Set(srv.tools.flatMap((t) => t.requiredScopes)));
          return (
            <li key={srv.id} className="mcp-server-item">
              <header>
                <label title={SERVER_HINTS[srv.id]}>
                  <input
                    type="checkbox"
                    checked={srv.enabledForConv}
                    onChange={(e) => void toggleServer(srv.id, e.target.checked)}
                  />
                  <strong>{srv.id}</strong>
                </label>
                <span className={`mcp-status mcp-status--${srv.connected ? "ok" : "off"}`}>
                  {srv.connected ? "connected" : "not connected"}
                </span>
              </header>
              <div className="mcp-tools">
                <em>Tools :</em>{" "}
                {srv.tools.length === 0 ? (
                  <span className="muted">aucun</span>
                ) : (
                  srv.tools.map((t) => (
                    <span key={t.name} className="mcp-tool" title={t.description}>
                      {t.name}
                    </span>
                  ))
                )}
              </div>
              {allScopes.length > 0 && (
                <div className="mcp-scopes">
                  <em>Scopes :</em>
                  {allScopes.map((s) => (
                    <label key={s} className="mcp-scope">
                      <input
                        type="checkbox"
                        disabled={!srv.enabledForConv}
                        checked={srv.grantedScopes.includes(s)}
                        onChange={(e) => void toggleScope(srv.id, s, e.target.checked)}
                      />
                      {s}
                    </label>
                  ))}
                </div>
              )}
              {srv.lastError && <div className="mcp-error">⚠ {srv.lastError}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
