import type { ConnectorInfo } from "../lib/types.ts";

interface Props {
  connectors: ConnectorInfo[];
  wsConnected: boolean;
}

export function SystemOverview({
  connectors,
  wsConnected,
}: Props): React.ReactElement {
  const total = connectors.length;
  const healthy = connectors.filter(
    (c) => c.enabled && c.health?.ok && !c.health?.cooldownUntil,
  ).length;
  const ratio = total > 0 ? healthy / total : 0;
  const pct = Math.round(ratio * 100);

  const radius = 36;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  const healthColor =
    ratio >= 0.8
      ? "var(--cc-status-live)"
      : ratio >= 0.5
        ? "var(--cc-status-wait)"
        : "var(--cc-status-error)";

  return (
    <div className="cc-card cc-card--system">
      <div className="cc-card__header">
        <span className="cc-card__title">System Overview</span>
        <span
          className={`cc-card__dot cc-card__dot--${wsConnected ? "live" : "offline"}`}
        />
      </div>

      <div className="cc-system__gauge-wrap">
        <svg className="cc-system__gauge" width="90" height="90" viewBox="0 0 90 90">
          <circle
            cx="45"
            cy="45"
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth="6"
          />
          <circle
            cx="45"
            cy="45"
            r={radius}
            fill="none"
            stroke={healthColor}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 45 45)"
            style={{ transition: "stroke-dashoffset 0.6s ease" }}
          />
        </svg>
        <div className="cc-system__gauge-text">
          <span className="cc-system__pct">{pct}%</span>
          <span className="cc-system__pct-label">santé</span>
        </div>
      </div>

      <div className="cc-system__stats">
        <div className="cc-system__stat">
          <span className="cc-system__stat-label">Agents OK</span>
          <span className="cc-system__stat-value">
            {healthy}/{total}
          </span>
        </div>
        <div className="cc-system__stat">
          <span className="cc-system__stat-label">WebSocket</span>
          <span
            className={`cc-system__stat-value cc-system__stat-value--${wsConnected ? "ok" : "ko"}`}
          >
            {wsConnected ? "live" : "down"}
          </span>
        </div>
        <div className="cc-system__stat">
          <span className="cc-system__stat-label">Keychain</span>
          <span className="cc-system__stat-value cc-system__stat-value--ok">
            actif
          </span>
        </div>
      </div>
    </div>
  );
}
