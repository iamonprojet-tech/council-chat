import type { ConnectorInfo, Mode } from "../lib/types.ts";
import { MODE_INFO, MODES } from "../lib/modes.ts";
import { AILogo } from "./AILogo.tsx";
import { isConnectorSelectable, selectableConnectorIds } from "../lib/connector_selection.ts";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  costsByAgent: Record<string, number>;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSwitchMode: (m: Mode) => void;
  onCommand: (cmd: string, args?: string) => void;
}

const AGENT_TAGLINE: Record<string, string> = {
  claude: "Raisonnement & écriture longue",
  codex: "Code & refactor",
  gemini: "Multimodal & search ancré",
  kimi: "Long contexte chinois/EN",
  ollama: "Local — privé, gratuit",
  deepseek: "Code & maths",
  perplexity: "Web search ancré",
  mock: "Stub local sans coût",
};

export function CommandCenter({
  connectors,
  selected,
  mode,
  costsByAgent,
  onToggle,
  onSelectAll,
  onSwitchMode,
  onCommand,
}: Props): React.ReactElement {
  const selectable = selectableConnectorIds(connectors);
  const allOn = selectable.length > 0 && selectable.every((id) => selected.includes(id));

  return (
    <div className="cc-welcome">
      <div className="cc-welcome__hero">
        <div className="cc-welcome__hero-row">
          <span className="cc-welcome__hero-logo">🐶</span>
          <h1 className="cc-welcome__hero-title">
            <span className="cc-welcome__hero-gradient">boby</span>
            <span className="cc-welcome__hero-sub">centre de commande</span>
          </h1>
        </div>
        <p className="cc-welcome__hero-tagline">
          Pilote tes agents IA depuis un seul cockpit. Active des participants,
          choisis un mode, lance le débat.
        </p>
      </div>

      <div className="cc-welcome__section">
        <div className="cc-welcome__section-head">
          <span className="cc-welcome__section-title">Mode de session</span>
          <span className="cc-welcome__section-hint">
            Change à tout moment, même en cours de discussion
          </span>
        </div>
        <div className="cc-welcome__modes">
          {MODES.map((m) => {
            const info = MODE_INFO[m];
            const active = mode === m;
            return (
              <button
                key={m}
                onClick={() => onSwitchMode(m)}
                className={`cc-welcome__mode ${active ? "cc-welcome__mode--active" : ""}`}
              >
                <span className="cc-welcome__mode-icon">{info.icon}</span>
                <span className="cc-welcome__mode-label">{info.label}</span>
                <span className="cc-welcome__mode-desc">{info.desc}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="cc-welcome__section">
        <div className="cc-welcome__section-head">
          <span className="cc-welcome__section-title">
            Agents disponibles
            {connectors.length === 0 ? (
              <span className="cc-welcome__count cc-welcome__count--empty">
                aucun connecteur chargé
              </span>
            ) : (
              <span className="cc-welcome__count">
                {selectable.length} disponibles · {selected.filter((id) => selectable.includes(id)).length} sélectionnés
              </span>
            )}
          </span>
          <button
            className="cc-welcome__all"
            onClick={onSelectAll}
            title="Sélectionner tous les agents"
          >
            {allOn ? "Désélectionner tout" : "Tous les sélectionner"}
          </button>
        </div>
        <div className="cc-welcome__agents">
          {connectors.map((c) => {
            const isSel = selected.includes(c.id);
            const selectableAgent = isConnectorSelectable(c);
            const ok = c.health?.ok ?? true;
            const cooldown =
              c.health?.cooldownUntil && c.health.cooldownUntil > Date.now();
            const status = !c.enabled
              ? { cls: "offline", label: "OFFLINE" }
              : cooldown
                ? { cls: "cooldown", label: "COOLDOWN" }
                : !ok
                  ? { cls: "error", label: "ERREUR" }
                  : { cls: "live", label: "LIVE" };
            const cost = costsByAgent[c.id] ?? 0;
            return (
              <button
                key={c.id}
                className={`cc-welcome__agent ${isSel ? "cc-welcome__agent--sel" : ""}`}
                data-ai={c.id}
                onClick={() => onToggle(c.id)}
                disabled={!selectableAgent}
                aria-disabled={!selectableAgent}
              >
                <div className="cc-welcome__agent-head">
                  <div
                    className="cc-welcome__agent-avatar"
                    data-ai={c.id}
                  >
                    <AILogo id={c.id} size={20} />
                    <span
                      className={`cc-welcome__agent-pulse cc-welcome__agent-pulse--${status.cls}`}
                    />
                  </div>
                  <div className="cc-welcome__agent-id">
                    <div className="cc-welcome__agent-name">
                      {c.displayName}
                    </div>
                    <div className="cc-welcome__agent-tag">
                      {AGENT_TAGLINE[c.id] ?? "connecteur"}
                    </div>
                  </div>
                  <span
                    className={`cc-welcome__agent-badge cc-welcome__agent-badge--${status.cls}`}
                  >
                    {status.label}
                  </span>
                </div>
                <div className="cc-welcome__agent-detail">
                  {c.health?.detail ?? "santé non vérifiée"}
                </div>
                <div className="cc-welcome__agent-stats">
                  <div className="cc-welcome__agent-stat">
                    <span className="cc-welcome__agent-stat-label">
                      Coût session
                    </span>
                    <span className="cc-welcome__agent-stat-value">
                      ${cost.toFixed(3)}
                    </span>
                  </div>
                  <div className="cc-welcome__agent-stat">
                    <span className="cc-welcome__agent-stat-label">Tier</span>
                    <span className="cc-welcome__agent-stat-value">
                      {c.tier === 0 ? "mock" : c.tier === 1 ? "stable" : "exp"}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="cc-welcome__section cc-welcome__section--compact">
        <div className="cc-welcome__section-head">
          <span className="cc-welcome__section-title">Actions rapides</span>
        </div>
        <div className="cc-welcome__actions">
          <button
            className="cc-welcome__action"
            onClick={() => onCommand("wo")}
          >
            <span className="cc-welcome__action-icon">📋</span>
            <span>Générer un Work Order</span>
          </button>
          <button
            className="cc-welcome__action"
            onClick={() => onCommand("clear")}
          >
            <span className="cc-welcome__action-icon">🧹</span>
            <span>Nouvelle conversation</span>
          </button>
          <button
            className="cc-welcome__action"
            onClick={() => onCommand("verify")}
          >
            <span className="cc-welcome__action-icon">🧪</span>
            <span>Auto-vérification</span>
          </button>
          <button
            className="cc-welcome__action"
            onClick={() => onCommand("cost")}
          >
            <span className="cc-welcome__action-icon">💰</span>
            <span>Estimer coût</span>
          </button>
        </div>
      </div>
    </div>
  );
}
