import { useEffect, useState } from "react";
import { api, type DashboardData } from "../lib/api.ts";
import { AILogo } from "./AILogo.tsx";
import type { Project } from "./ProjectSelector.tsx";

interface Props {
  currentProject: Project | null;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onOpenWorkOrder: () => void;
  onOpenSettings: () => void;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const diff = Date.now() - t;
  const m = Math.round(diff / 60_000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  if (d < 30) return `il y a ${d} j`;
  return new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" });
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return "Bonne nuit";
  if (h < 12) return "Bonjour";
  if (h < 18) return "Bon après-midi";
  return "Bonsoir";
}

export function Dashboard(props: Props): React.ReactElement {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const projectId = props.currentProject?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api.dashboard(projectId).then((d) => {
      if (cancelled) return;
      // Lecture défensive : si /api/dashboard renvoie un { error } (auth
      // perdue, backend mort), on affiche l'erreur plutôt que de crash.
      const errObj = d as unknown as { error?: string };
      if (errObj.error) {
        setError(errObj.error);
        setData(null);
      } else {
        setData(d);
      }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [projectId]);

  if (loading) {
    return (
      <div className="dashboard dashboard--loading">
        <div className="dashboard__spinner">Chargement du tableau de bord…</div>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="dashboard dashboard--err">
        <div className="dashboard__spinner">
          Tableau de bord indisponible{error ? ` — ${error}` : "."}
        </div>
      </div>
    );
  }

  const stats = data.stats;
  const okConnectors = data.connectors.filter((c) => c.health?.ok).length;
  const totalConnectors = data.connectors.length;

  return (
    <div className="dashboard">
      <header className="dashboard__hero">
        <div className="dashboard__hero-text">
          <div className="dashboard__hero-greet">{greeting()}.</div>
          <h1 className="dashboard__hero-title">
            {props.currentProject ? (
              <>
                <span
                  className="dashboard__hero-dot"
                  style={{ background: props.currentProject.color || "#7c9cff" }}
                />
                {props.currentProject.name}
              </>
            ) : (
              "Tableau de bord boby"
            )}
          </h1>
          {props.currentProject?.root_path && (
            <div className="dashboard__hero-path" title={props.currentProject.root_path}>
              {props.currentProject.root_path}
            </div>
          )}
        </div>
        <div className="dashboard__hero-actions">
          <button className="btn btn--primary" onClick={props.onNewConversation}>
            ＋ Nouvelle conversation
          </button>
        </div>
      </header>

      <section className="dash-stats">
        <Stat label="Conversations" value={stats.conversations} />
        <Stat label="Messages" value={stats.messages} />
        <Stat label="Runs total" value={stats.runs_total} />
        <Stat label="Runs (24 h)" value={stats.runs_24h} accent={stats.runs_24h > 0} />
        <Stat label="WO ouverts" value={stats.work_orders_open} accent={stats.work_orders_open > 0} />
        <Stat
          label="Connecteurs sains"
          value={`${okConnectors}/${totalConnectors}`}
          accent={okConnectors === totalConnectors && totalConnectors > 0}
          warn={okConnectors < totalConnectors}
        />
      </section>

      <section className="dash-grid">
        {/* Conversations récentes */}
        <article className="dash-card">
          <header className="dash-card__head">
            <h2>Conversations récentes</h2>
            <span className="dash-card__count">{data.recentConversations.length}</span>
          </header>
          {data.recentConversations.length === 0 && (
            <div className="dash-card__empty">
              Aucune conversation pour l'instant.
              <button className="dash-card__cta" onClick={props.onNewConversation}>
                Démarre la première →
              </button>
            </div>
          )}
          <ul className="dash-card__list">
            {data.recentConversations.map((c) => (
              <li key={c.id}>
                <button
                  className="dash-card__row"
                  onClick={() => props.onSelectConversation(c.id)}
                >
                  <div className="dash-card__row-main">
                    <div className="dash-card__row-title">{c.title}</div>
                    <div className="dash-card__row-sub">
                      {c.last_message_preview
                        ? c.last_message_preview.replace(/\s+/g, " ").slice(0, 90)
                        : "Conversation vide"}
                    </div>
                  </div>
                  <div className="dash-card__row-meta">
                    <span className="dash-card__row-count">{c.message_count} msg</span>
                    <span className="dash-card__row-time">{formatRelativeTime(c.updated_at)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </article>

        {/* Runs en cours */}
        <article className="dash-card">
          <header className="dash-card__head">
            <h2>Runs en cours</h2>
            <span className={`dash-card__count ${data.activeRuns.length > 0 ? "dash-card__count--live" : ""}`}>
              {data.activeRuns.length}
            </span>
          </header>
          {data.activeRuns.length === 0 ? (
            <div className="dash-card__empty">Aucun run actif.</div>
          ) : (
            <ul className="dash-card__list">
              {data.activeRuns.map((r) => (
                <li key={r.id} className="dash-card__row dash-card__row--static">
                  <div className="dash-card__row-main">
                    <div className="dash-card__row-title">
                      <span className={`run-status run-status--${r.status}`}>{r.status}</span>
                      <span className="run-exec">{r.executor}</span>
                    </div>
                    <div className="dash-card__row-sub" title={r.project_path}>
                      {r.conversation_title ?? "—"} · {r.project_path}
                    </div>
                  </div>
                  <div className="dash-card__row-meta">
                    <span className="dash-card__row-time">
                      {formatRelativeTime(r.started_at ?? r.created_at)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>

        {/* Work orders en attente */}
        <article className="dash-card">
          <header className="dash-card__head">
            <h2>Work orders en attente</h2>
            <span className={`dash-card__count ${data.pendingWorkOrders.length > 0 ? "dash-card__count--warn" : ""}`}>
              {data.pendingWorkOrders.length}
            </span>
          </header>
          {data.pendingWorkOrders.length === 0 ? (
            <div className="dash-card__empty">Aucun work order ouvert.</div>
          ) : (
            <ul className="dash-card__list">
              {data.pendingWorkOrders.map((wo) => (
                <li key={wo.id} className="dash-card__row dash-card__row--static">
                  <div className="dash-card__row-main">
                    <div className="dash-card__row-title">
                      <span className={`wo-status wo-status--${wo.status}`}>{wo.status}</span>
                      <span className="dash-card__row-id">{wo.id.slice(0, 8)}</span>
                    </div>
                    <div className="dash-card__row-sub">
                      {wo.conversation_title ?? "Sans conversation source"}
                    </div>
                  </div>
                  <div className="dash-card__row-meta">
                    <span className="dash-card__row-time">{formatRelativeTime(wo.created_at)}</span>
                    <button
                      className="dash-card__link-btn"
                      onClick={props.onOpenWorkOrder}
                      title="Ouvrir le panneau Work Order"
                    >
                      Ouvrir →
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>

        {/* Santé connecteurs */}
        <article className="dash-card">
          <header className="dash-card__head">
            <h2>Connecteurs</h2>
            <button className="dash-card__link-btn" onClick={props.onOpenSettings}>
              Gérer →
            </button>
          </header>
          <ul className="dash-card__list dash-card__list--grid">
            {data.connectors.map((c) => {
              const ok = !!c.health?.ok;
              const detail = c.health?.detail;
              return (
                <li
                  key={c.id}
                  className={`conn-tile ${ok ? "conn-tile--ok" : "conn-tile--ko"} ${!c.enabled ? "conn-tile--disabled" : ""}`}
                  data-conn={c.id}
                  title={detail ?? c.displayName}
                >
                  <div className="conn-tile__logo">
                    <AILogo id={c.id} size={20} />
                  </div>
                  <div className="conn-tile__name">{c.displayName}</div>
                  <div className="conn-tile__status">
                    {!c.enabled ? "désactivé" : ok ? "OK" : "KO"}
                  </div>
                </li>
              );
            })}
          </ul>
        </article>
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  accent = false,
  warn = false,
}: {
  label: string;
  value: number | string;
  accent?: boolean;
  warn?: boolean;
}): React.ReactElement {
  return (
    <div className={`stat ${accent ? "stat--accent" : ""} ${warn ? "stat--warn" : ""}`}>
      <div className="stat__value">{value}</div>
      <div className="stat__label">{label}</div>
    </div>
  );
}
