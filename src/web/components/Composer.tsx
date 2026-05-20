import { useState } from "react";
import type { ConnectorInfo, Mode } from "../lib/types.ts";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onJudge: (id: string) => void;
  onSend: (text: string) => void;
  onMaxRounds: (n: number) => void;
  onStop: () => void;
}

export function Composer(props: Props): React.ReactElement {
  const { connectors, selected, mode, judgeId, busy, maxRounds } = props;
  const [text, setText] = useState("");

  const send = (): void => {
    const t = text.trim();
    if (!t || busy || selected.length === 0) return;
    props.onSend(t);
    setText("");
  };

  const allOn = connectors.length > 0 && connectors.every((c) => selected.includes(c.id));
  const selectedConnectors = connectors.filter((c) => selected.includes(c.id));

  return (
    <div className="composer">
      <div className="participants">
        <button
          className={`chip chip--all ${allOn ? "chip--on" : ""}`}
          onClick={props.onSelectAll}
        >
          @Tous
        </button>
        {connectors.map((c) => {
          const on = selected.includes(c.id);
          const ko = c.health ? !c.health.ok : false;
          return (
            <button
              key={c.id}
              className={`chip ${on ? "chip--on" : ""} ${ko ? "chip--ko" : ""}`}
              title={c.health?.detail ?? "santé non vérifiée"}
              onClick={() => props.onToggle(c.id)}
            >
              <span className="chip__dot">{ko ? "○" : "●"}</span>@{c.displayName}
            </button>
          );
        })}
      </div>

      {mode === "debate" && selectedConnectors.length > 0 && (
        <div className="field" style={{ marginBottom: 8 }}>
          <label>Juge — produit la synthèse du round 3</label>
          <select value={judgeId} onChange={(e) => props.onJudge(e.target.value)}>
            {selectedConnectors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName}
              </option>
            ))}
          </select>
        </div>
      )}

      {mode === "discussion" && (
        <div className="field" style={{ marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
          <label>Tours auto : {maxRounds}</label>
          <input
            type="range"
            min={1}
            max={10}
            value={maxRounds}
            onChange={(e) => props.onMaxRounds(Number(e.target.value))}
            disabled={busy}
          />
        </div>
      )}

      <div className="composer__row">
        <textarea
          className="composer__input"
          placeholder="Écris au conseil…  (Entrée = envoyer · Maj+Entrée = nouvelle ligne)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button
          className="btn btn--primary"
          disabled={busy || !text.trim() || selected.length === 0}
          onClick={send}
        >
          {busy ? "…" : "Envoyer"}
        </button>
        {mode === "discussion" && busy && (
          <button className="btn btn--danger" onClick={props.onStop}>
            Stop
          </button>
        )}
      </div>
      <div className="composer__hint">
        {selected.length} participant(s) · mode {mode}
        {selected.length === 0 && " · sélectionne au moins une IA"}
      </div>
    </div>
  );
}
