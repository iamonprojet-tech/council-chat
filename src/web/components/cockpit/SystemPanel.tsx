// SystemPanel — panel droit + drawer mobile.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// Animations via transition CSS (pas Motion), exactement comme la maquette.

import type React from "react";
import { StatusDot } from "./StatusDot.tsx";

export function SystemPanel(): React.ReactElement {
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 h-12 border-b" style={{ borderColor: "var(--border)" }}>
        <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>System</span>
        <StatusDot status="live" />
      </div>

      <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center gap-4">
          <svg viewBox="0 0 64 64" className="w-16 h-16 -rotate-90 shrink-0">
            <circle cx="32" cy="32" r="26" fill="none" stroke="var(--surface-2)" strokeWidth="5" />
            <circle cx="32" cy="32" r="26" fill="none" stroke="var(--primary)" strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={`${0.5 * 2 * Math.PI * 26} ${2 * Math.PI * 26}`}
              style={{ transition: "stroke-dasharray 600ms var(--ease)" }} />
          </svg>
          <div>
            <div className="serif text-3xl font-medium leading-none">50<span style={{ color: "var(--fg-subtle)" }} className="text-xl">%</span></div>
            <div className="text-[10px] uppercase tracking-[0.16em] mt-1.5" style={{ color: "var(--fg-muted)" }}>santé</div>
          </div>
        </div>
        <dl className="mt-5 space-y-2.5 text-[13px]">
          <div className="flex justify-between"><dt style={{ color: "var(--fg-muted)" }}>Agents OK</dt><dd className="mono">4 / 8</dd></div>
          <div className="flex justify-between"><dt style={{ color: "var(--fg-muted)" }}>WebSocket</dt><dd className="mono" style={{ color: "var(--success)" }}>live</dd></div>
          <div className="flex justify-between"><dt style={{ color: "var(--fg-muted)" }}>Keychain</dt><dd className="mono">actif</dd></div>
        </dl>
      </div>

      <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>Activity</span>
          <span className="mono text-[11px]" style={{ color: "var(--fg-subtle)" }}>0</span>
        </div>
        <p className="text-[13px] italic leading-relaxed" style={{ color: "var(--fg-subtle)" }}>Aucune activité — démarre une conversation.</p>
      </div>

      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>Usage 7j</span>
          <span className="serif text-base">$3.66</span>
        </div>
        <div className="flex items-end gap-1.5 h-14">
          {[0.3, 0.5, 0.4, 0.7, 0.6, 0.85, 1].map((h, i) => (
            <div key={i} className="flex-1 rounded-sm"
              style={{
                background: i === 6 ? "var(--primary)" : "var(--surface-3)",
                height: `${h * 100}%`,
                transition: "height 600ms var(--ease)",
                transitionDelay: `${i * 40}ms`,
              }} />
          ))}
        </div>
        <div className="flex justify-between mt-2 mono text-[10px]" style={{ color: "var(--fg-subtle)" }}>
          {["-6","-5","-4","-3","-2","-1","auj."].map((d) => <span key={d}>{d}</span>)}
        </div>
      </div>
    </div>
  );
}
