// PR74 — MCP Panel : toggle on/off par serveur, statut, scope viewer.
//
// Usage : intégré dans SettingsPanel ou CommandCenter selon UX choisi.
// Pour PR74, montré dans SettingsPanel sous une nouvelle section "MCP Servers".
//
// La conv courante est requise. Si pas de conv active, panel affiche
// "Sélectionner une conversation pour configurer ses MCP servers".

import React, { useEffect, useState, useRef } from "react";
import { errorMessage } from "../lib/api_error.ts";
import { resolveMcpPanelAccess } from "../lib/mcp_panel_access.ts";
import {
  beginMcpPanelAction,
  beginMcpPanelRequest,
  isLiveMcpPanelAction,
  isLiveMcpPanelRequest,
  type McpPanelAction,
} from "../lib/mcp_panel_request.ts";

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
  call_state?: "callable" | "NOT_SUPPORTED";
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

function serverLabel(id: string): string {
  const raw = id.startsWith("mcp:") ? id.slice(4) : id;
  return raw.split(/[_-]/).filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

export function McpPanel({ conversationId }: McpPanelProps): React.ReactElement {
  const [status, setStatus] = useState<McpStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<(() => Promise<unknown>) | null>(null);
  const clockRef = useRef({ seq: 0 });
  const abortRef = useRef<AbortController | null>(null);
  const convRef = useRef(conversationId);
  convRef.current = conversationId;

  const isActionLive = (action: McpPanelAction): boolean =>
    isLiveMcpPanelAction(clockRef.current, action, convRef.current);

  const startPanelAction = (convId: string): McpPanelAction => {
    if (abortRef.current) abortRef.current.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    return beginMcpPanelAction(clockRef.current, convId);
  };

  useEffect(() => {
    if (abortRef.current) abortRef.current.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = beginMcpPanelRequest(clockRef.current);
    setRetryAction(null);
    setError(null);
    setStatus(null);
    setMutating(false);

    if (!conversationId) {
      setLoading(false);
      return () => ac.abort();
    }

    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(
          `/api/mcp/gateway/status?conversationId=${encodeURIComponent(conversationId)}`,
          { signal: ac.signal },
        );
        if (!isLiveMcpPanelRequest(clockRef.current, seq)) return;
        if (!res.ok) {
          setError(`HTTP ${res.status} — statut MCP indisponible`);
          setStatus(null);
          setRetryAction(() => () => {
            if (abortRef.current) abortRef.current.abort();
            const next = new AbortController();
            abortRef.current = next;
            const live = beginMcpPanelRequest(clockRef.current);
            return loadStatus(conversationId, live, next);
          });
          return;
        }
        const json = (await res.json()) as McpStatusResponse;
        if (!isLiveMcpPanelRequest(clockRef.current, seq)) return;
        setStatus(json);
        setRetryAction(null);
      } catch (e) {
        if (!isLiveMcpPanelRequest(clockRef.current, seq) || ac.signal.aborted) return;
        setError((e as Error).message);
        setRetryAction(() => () => loadStatus(conversationId, beginMcpPanelRequest(clockRef.current), ac));
      } finally {
        if (isLiveMcpPanelRequest(clockRef.current, seq)) setLoading(false);
      }
    })();

    return () => {
      ac.abort();
    };
  }, [conversationId]);

  const loadStatus = async (
    convId: string,
    seq: number,
    ac: AbortController,
  ): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/mcp/gateway/status?conversationId=${encodeURIComponent(convId)}`,
        { signal: ac.signal },
      );
      if (!isLiveMcpPanelRequest(clockRef.current, seq)) return;
      if (!res.ok) {
        setError(`HTTP ${res.status} — statut MCP indisponible`);
        setStatus(null);
        return;
      }
      const json = (await res.json()) as McpStatusResponse;
      if (!isLiveMcpPanelRequest(clockRef.current, seq)) return;
      setStatus(json);
      setRetryAction(null);
    } catch (e) {
      if (!isLiveMcpPanelRequest(clockRef.current, seq) || ac.signal.aborted) return;
      setError((e as Error).message);
    } finally {
      if (isLiveMcpPanelRequest(clockRef.current, seq)) setLoading(false);
    }
  };

  const postState = async (
    action: McpPanelAction,
    body: Record<string, unknown>,
    failLabel: string,
  ): Promise<boolean> => {
    const ac = abortRef.current ?? new AbortController();
    abortRef.current = ac;
    setMutating(true);
    setError(null);
    try {
      const res = await fetch("/api/mcp/gateway/state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, conversationId: action.conversationId }),
        signal: ac.signal,
      });
      if (!isActionLive(action)) return false;
      if (!res.ok) {
        setError(`HTTP ${res.status} — ${failLabel}. Réessaie ou vérifie la conversation.`);
        return false;
      }
      await loadStatus(action.conversationId, action.seq, ac);
      return isActionLive(action);
    } catch (e) {
      if (!isActionLive(action) || ac.signal.aborted) return false;
      setError(`${failLabel} : ${errorMessage(e)}. Réessaie.`);
      return false;
    } finally {
      if (isActionLive(action)) setMutating(false);
    }
  };

  const retryMutation = (
    body: Record<string, unknown>,
    failLabel: string,
  ): (() => Promise<void>) => {
    return async () => {
      const conv = convRef.current;
      if (!conv) return;
      const action = startPanelAction(conv);
      const ok = await postState(action, body, failLabel);
      if (!isActionLive(action)) return;
      if (ok) setRetryAction(null);
      else setRetryAction(() => retryMutation(body, failLabel));
    };
  };

  const toggleServer = async (server: string, enabled: boolean): Promise<void> => {
    if (!conversationId || mutating) return;
    const action = startPanelAction(conversationId);
    const body = { server, enabled, grantedScopes: [] };
    const ok = await postState(action, body, "activation refusée");
    if (!isActionLive(action)) return;
    if (ok) setRetryAction(null);
    else setRetryAction(() => retryMutation(body, "activation refusée"));
  };

  const toggleScope = async (server: string, scope: string, granted: boolean): Promise<void> => {
    if (!conversationId || !status || mutating) return;
    const srv = status.servers.find((s) => s.id === server);
    if (!srv) return;
    const next = new Set(srv.grantedScopes);
    if (granted) next.add(scope);
    else next.delete(scope);
    const action = startPanelAction(conversationId);
    const ok = await postState(
      action,
      { server, grantedScopes: Array.from(next) },
      "modification de scope refusée",
    );
    if (!isActionLive(action)) return;
    if (ok) setRetryAction(null);
    else {
      setRetryAction(() =>
        retryMutation({ server, grantedScopes: Array.from(next) }, "modification de scope refusée"),
      );
    }
  };

  const access = resolveMcpPanelAccess(conversationId);
  if (access.kind === "needs_conversation") {
    return (
      <div className="mcp-panel mcp-panel--empty" role="status">
        <h3>{access.title}</h3>
        <p>{access.message}</p>
      </div>
    );
  }

  if (loading && !status) {
    return (
      <div className="mcp-panel" role="status" data-conversation-id={access.conversationId}>
        Chargement…
      </div>
    );
  }
  if (error && !status) {
    return (
      <div className="mcp-panel mcp-panel--error" role="alert" data-conversation-id={access.conversationId}>
        Erreur : {error}
        <button type="button" onClick={() => void (retryAction ?? (() => loadStatus(access.conversationId, beginMcpPanelRequest(clockRef.current), abortRef.current ?? new AbortController())))()}>
          Réessayer
        </button>
      </div>
    );
  }
  if (!status) return <div className="mcp-panel" role="status">Aucun statut MCP.</div>;
  if (status.servers.length === 0) {
    return (
      <div className="mcp-panel mcp-panel--empty" role="status" data-conversation-id={access.conversationId}>
        <h3>Outils MCP</h3>
        <p>Aucun serveur connu pour cette conversation.</p>
      </div>
    );
  }

  return (
    <div
      className="mcp-panel"
      data-testid="mcp-panel"
      data-conversation-id={access.conversationId}
      data-mutating={mutating ? "1" : "0"}
    >
      {(loading || mutating) && <div className="muted" role="status">{mutating ? "Modification…" : "Actualisation…"}</div>}
      {error && (
        <div className="mcp-panel mcp-panel--error" role="alert">
          Erreur : {error}
          <button type="button" onClick={() => void (retryAction ?? (() => loadStatus(access.conversationId, beginMcpPanelRequest(clockRef.current), abortRef.current ?? new AbortController())))()}>Réessayer</button>
        </div>
      )}
      <h3>Outils MCP de cette conversation</h3>
      <p className="muted">
        Tout est <strong>désactivé par défaut</strong>. N’active que les services et autorisations nécessaires.
        Chaque appel reste contrôlé et inscrit dans le journal d’audit.
      </p>
      <ul className="mcp-server-list">
        {status.servers.map((srv) => {
          const allScopes = Array.from(new Set(srv.tools.flatMap((t) => t.requiredScopes)));
          const callable = srv.call_state !== "NOT_SUPPORTED";
          return (
            <li key={srv.id} className="mcp-server-item">
              <header className="mcp-server-item__head">
                <label className="mcp-server-toggle">
                  {callable ? (
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`${srv.enabledForConv ? "Désactiver" : "Activer"} ${serverLabel(srv.id)} pour cette conversation`}
                      disabled={mutating}
                      checked={srv.enabledForConv}
                      onChange={(e) => void toggleServer(srv.id, e.target.checked)}
                    />
                  ) : (
                    <span className="mcp-status mcp-status--off">Non pris en charge</span>
                  )}
                  <span>
                    <strong>{serverLabel(srv.id)}</strong>
                    <small>{srv.id}</small>
                  </span>
                </label>
                <span className={`mcp-status mcp-status--${srv.connected ? "ok" : "off"}`}>
                  {srv.connected ? "Disponible" : "Indisponible"}
                </span>
              </header>
              {srv.tools.length === 0 ? (
                <div className="mcp-tools">
                  <em>Outils</em>
                  <span className="muted">aucun</span>
                </div>
              ) : (
                <details className="mcp-tools-disclosure" open={srv.tools.length <= 3}>
                  <summary>
                    {srv.tools.length} {srv.tools.length === 1 ? "outil disponible" : "outils disponibles"}
                  </summary>
                  <div className="mcp-tools">
                    {srv.tools.map((t) => (
                      <span key={t.name} className="mcp-tool" title={t.description}>
                        {t.name}
                      </span>
                    ))}
                  </div>
                </details>
              )}
              {allScopes.length > 0 && (
                <div className="mcp-scopes">
                  <em>Autorisations</em>
                  {allScopes.map((s) => (
                    <label key={s} className="mcp-scope">
                      <input
                        type="checkbox"
                        aria-label={`${srv.grantedScopes.includes(s) ? "Retirer" : "Accorder"} l’autorisation ${s} à ${serverLabel(srv.id)}`}
                        disabled={mutating || !srv.enabledForConv}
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
