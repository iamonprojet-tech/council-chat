// SystemPanel — panel droit du cockpit (étape 4).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// Périmètre :
//   - Header sticky « System » + StatusDot.
//   - Donut santé (Motion) + stats Agents/WebSocket/Keychain.
//   - Activity Feed (vide par défaut).
//   - Barres Usage 7j (Motion, stagger).

import type React from "react";
import { motion } from "motion/react";

// TODO: brancher au state applicatif (santé WebSocket réel, agents OK depuis
// store agents, activity feed depuis store events, usage depuis API budget)
// lors de la phase post-refonte UI.
const healthPercent = 50;
const stats = {
  agentsOk: "4 / 8",
  webSocket: "live",
  keychain: "actif",
};
const activity = {
  count: 0,
  emptyText: "Aucune activité — démarre une conversation.",
};
const usage = {
  total: "$3.66",
  bars: [0.3, 0.5, 0.4, 0.7, 0.6, 0.85, 1],
  labels: ["-6", "-5", "-4", "-3", "-2", "-1", "auj."],
};

const RADIUS = 26;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const EASE_OUT_EXPO: [number, number, number, number] = [0.32, 0.72, 0, 1];

type DotStatus = "live" | "error" | "idle";

function StatusDot({ status }: { status: DotStatus }): React.ReactElement {
  const color =
    status === "live"
      ? "var(--success)"
      : status === "error"
        ? "var(--danger)"
        : "var(--idle)";
  return (
    <span
      className={`inline-block w-1.5 h-1.5 rounded-full${
        status === "live" ? " pulse-dot" : ""
      }`}
      style={{ background: color }}
    />
  );
}

export function SystemPanel(): React.ReactElement {
  return (
    <div className="flex flex-col h-full">
      {/* ─── 1. Header de panel ──────────────────────────────────── */}
      <div
        className="flex items-center justify-between px-4 h-12 border-b"
        style={{ borderColor: "var(--border)" }}
      >
        <span
          className="text-[10px] uppercase tracking-[0.16em] font-medium"
          style={{ color: "var(--fg-muted)" }}
        >
          System
        </span>
        <StatusDot status="live" />
      </div>

      {/* ─── 2. Section santé ───────────────────────────────────── */}
      <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center gap-4">
          <svg viewBox="0 0 64 64" className="w-16 h-16 -rotate-90 shrink-0">
            <circle
              cx={32}
              cy={32}
              r={RADIUS}
              fill="none"
              stroke="var(--surface-2)"
              strokeWidth={5}
            />
            <motion.circle
              cx={32}
              cy={32}
              r={RADIUS}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={5}
              strokeLinecap="round"
              initial={{ strokeDasharray: `0 ${CIRCUMFERENCE}` }}
              animate={{
                strokeDasharray: `${(healthPercent / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`,
              }}
              transition={{ duration: 0.6, ease: EASE_OUT_EXPO }}
            />
          </svg>
          <div>
            <div
              className="serif text-3xl font-medium leading-none"
              style={{ color: "var(--fg)" }}
            >
              {healthPercent}
              <span className="text-xl" style={{ color: "var(--fg-subtle)" }}>
                %
              </span>
            </div>
            <div
              className="text-[10px] uppercase tracking-[0.16em] mt-1.5"
              style={{ color: "var(--fg-muted)" }}
            >
              santé
            </div>
          </div>
        </div>
        <dl className="mt-5 space-y-2.5 text-[13px]">
          <div className="flex justify-between">
            <dt style={{ color: "var(--fg-muted)" }}>Agents OK</dt>
            <dd className="mono" style={{ color: "var(--fg)" }}>
              {stats.agentsOk}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt style={{ color: "var(--fg-muted)" }}>WebSocket</dt>
            <dd className="mono" style={{ color: "var(--success)" }}>
              {stats.webSocket}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt style={{ color: "var(--fg-muted)" }}>Keychain</dt>
            <dd className="mono" style={{ color: "var(--fg)" }}>
              {stats.keychain}
            </dd>
          </div>
        </dl>
      </div>

      {/* ─── 3. Section Activity Feed ────────────────────────────── */}
      <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center justify-between mb-2.5">
          <span
            className="text-[10px] uppercase tracking-[0.16em] font-medium"
            style={{ color: "var(--fg-muted)" }}
          >
            Activity
          </span>
          <span
            className="mono text-[11px]"
            style={{ color: "var(--fg-subtle)" }}
          >
            {activity.count}
          </span>
        </div>
        <p
          className="text-[13px] italic leading-relaxed"
          style={{ color: "var(--fg-subtle)" }}
        >
          {activity.emptyText}
        </p>
      </div>

      {/* ─── 4. Section Usage 7j ────────────────────────────────── */}
      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <span
            className="text-[10px] uppercase tracking-[0.16em] font-medium"
            style={{ color: "var(--fg-muted)" }}
          >
            Usage 7j
          </span>
          <span className="serif text-base" style={{ color: "var(--fg)" }}>
            {usage.total}
          </span>
        </div>
        <div className="flex items-end gap-1.5 h-14">
          {usage.bars.map((h, i) => (
            <motion.div
              // eslint-disable-next-line react/no-array-index-key
              key={i}
              className="flex-1 rounded-sm"
              style={{
                background:
                  i === usage.bars.length - 1
                    ? "var(--primary)"
                    : "var(--surface-3)",
              }}
              initial={{ height: 0 }}
              animate={{ height: `${h * 100}%` }}
              transition={{
                duration: 0.6,
                ease: EASE_OUT_EXPO,
                delay: i * 0.04,
              }}
            />
          ))}
        </div>
        <div
          className="flex justify-between mt-2 mono text-[10px]"
          style={{ color: "var(--fg-subtle)" }}
        >
          {usage.labels.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
