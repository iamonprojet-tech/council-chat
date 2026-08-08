import { useMemo, useRef, useState } from "react";
import { Send, Square, Users } from "lucide-react";

import type { ConnectorInfo, Mode } from "../../lib/types.ts";

export type WorkspaceMode = Extract<Mode, "direct" | "discussion" | "debate">;

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: WorkspaceMode;
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  onToggle: (id: string) => void;
  onSelectCore: () => void;
  onMode: (mode: WorkspaceMode) => void;
  onJudge: (id: string) => void;
  onMaxRounds: (rounds: number) => void;
  onSend: (text: string) => void;
  onStop: () => void;
}

const MODES: Array<{ id: WorkspaceMode; label: string; description: string }> = [
  { id: "direct", label: "Direct", description: "Une réponse rapide des agents sélectionnés." },
  { id: "discussion", label: "Équipe", description: "Les agents se répondent pendant quelques tours." },
  { id: "debate", label: "Revue", description: "Propositions, critiques croisées, puis synthèse." },
];

export function WorkspaceComposer(props: Props): React.ReactElement {
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selectedConnectors = useMemo(
    () => props.connectors.filter((connector) => props.selected.includes(connector.id)),
    [props.connectors, props.selected],
  );

  const submit = (): void => {
    const prompt = text.trim();
    if (!prompt || props.busy || props.selected.length === 0) return;
    props.onSend(prompt);
    setText("");
  };

  return (
    <section className="ws-composer" aria-label="Composer une mission pour le conseil">
      <div className="ws-composer__toolbar">
        <div className="ws-segments" aria-label="Mode du conseil">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`ws-segment ${props.mode === item.id ? "ws-segment--active" : ""}`}
              onClick={() => props.onMode(item.id)}
              title={item.description}
              disabled={props.busy}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="ws-action ws-action--quiet"
          onClick={props.onSelectCore}
          disabled={props.busy}
          title="Sélectionner Claude, Codex, Kimi et Gemini lorsqu'ils sont disponibles"
        >
          <Users size={15} aria-hidden="true" /> Conseil principal
        </button>
      </div>

      <div className="ws-composer__agents" aria-label="Agents sélectionnés">
        {props.connectors.map((connector) => {
          const selected = props.selected.includes(connector.id);
          const available = connector.enabled && connector.health?.ok !== false;
          return (
            <button
              key={connector.id}
              type="button"
              className={`ws-agent-chip ${selected ? "ws-agent-chip--active" : ""}`}
              onClick={() => props.onToggle(connector.id)}
              disabled={!available || props.busy}
              title={connector.health?.detail ?? connector.kind}
            >
              <span className={`ws-status-dot ${available ? "ws-status-dot--ok" : "ws-status-dot--down"}`} />
              {connector.displayName}
            </button>
          );
        })}
      </div>

      {(props.mode === "discussion" || props.mode === "debate") && (
        <div className="ws-composer__options">
          {props.mode === "discussion" && (
            <label>
              Tours
              <select
                value={props.maxRounds}
                onChange={(event) => props.onMaxRounds(Number(event.target.value))}
                disabled={props.busy}
              >
                {[2, 3, 4, 5].map((rounds) => (
                  <option key={rounds} value={rounds}>{rounds}</option>
                ))}
              </select>
            </label>
          )}
          {props.mode === "debate" && selectedConnectors.length > 0 && (
            <label>
              Juge final
              <select
                value={props.judgeId || selectedConnectors[0]!.id}
                onChange={(event) => props.onJudge(event.target.value)}
                disabled={props.busy}
              >
                {selectedConnectors.map((connector) => (
                  <option key={connector.id} value={connector.id}>{connector.displayName}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      <div className="ws-composer__input-row">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder="Décris le résultat attendu, les contraintes et les critères de réussite…"
          rows={3}
          disabled={props.busy}
        />
        {props.busy && props.mode === "discussion" ? (
          <button type="button" className="ws-action ws-action--danger" onClick={props.onStop}>
            <Square size={15} aria-hidden="true" /> Arrêter
          </button>
        ) : (
          <button
            type="button"
            className="ws-action ws-action--primary"
            onClick={submit}
            disabled={!text.trim() || props.busy || props.selected.length === 0}
          >
            <Send size={16} aria-hidden="true" /> Envoyer
          </button>
        )}
      </div>

      <div className="ws-composer__foot">
        <span>{props.selected.length} agent(s)</span>
        <span>Entrée pour envoyer · Maj+Entrée pour une nouvelle ligne</span>
      </div>
    </section>
  );
}
