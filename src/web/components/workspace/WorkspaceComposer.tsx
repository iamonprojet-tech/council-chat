import { useEffect, useMemo, useRef, useState } from "react";
import { Send, Square, Users } from "lucide-react";

import type { ConnectorInfo } from "../../lib/types.ts";

export type WorkspaceMode = "direct" | "discussion" | "debate";

const MODE_OPTIONS: ReadonlyArray<{
  id: WorkspaceMode;
  label: string;
  description: string;
}> = [
  { id: "direct", label: "Direct", description: "Une réponse rapide des agents choisis" },
  { id: "discussion", label: "Équipe", description: "Les agents se répondent sur plusieurs tours" },
  { id: "debate", label: "Revue", description: "Propositions indépendantes, critique puis verdict" },
];

export interface WorkspaceComposerProps {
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

export function WorkspaceComposer(props: WorkspaceComposerProps): React.ReactElement {
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const connectors = useMemo(
    () => props.connectors.filter((connector) => connector.enabled && connector.id !== "mock"),
    [props.connectors],
  );
  const selectedConnectors = useMemo(
    () => connectors.filter((connector) => props.selected.includes(connector.id)),
    [connectors, props.selected],
  );

  useEffect(() => {
    if (props.mode !== "debate") return;
    if (selectedConnectors.some((connector) => connector.id === props.judgeId)) return;
    props.onJudge(selectedConnectors[0]?.id ?? "");
  }, [props.mode, props.judgeId, props.onJudge, selectedConnectors]);

  const submit = (): void => {
    const prompt = text.trim();
    if (!prompt || props.busy || props.selected.length === 0) return;
    props.onSend(prompt);
    setText("");
    textareaRef.current?.focus();
  };

  return (
    <section className="ws-composer" aria-label="Composer une mission pour le conseil">
      <div className="ws-composer__modes" role="group" aria-label="Mode de collaboration">
        {MODE_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`ws-mode ${props.mode === option.id ? "ws-mode--active" : ""}`}
            onClick={() => props.onMode(option.id)}
            disabled={props.busy}
            title={option.description}
          >
            <strong>{option.label}</strong>
            <span>{option.description}</span>
          </button>
        ))}
      </div>

      <div className="ws-composer__toolbar">
        <div>
          <span className="ws-composer__mode-label">Agents mobilisés</span>
          <strong>{props.selected.length}</strong>
        </div>
        <button
          type="button"
          className="ws-action ws-action--quiet"
          onClick={props.onSelectCore}
          disabled={props.busy || connectors.length === 0}
          title="Mobiliser les meilleurs agents disponibles pour une décision importante"
        >
          <Users size={15} aria-hidden="true" /> Conseil principal
        </button>
      </div>

      <div className="ws-composer__agents" aria-label="Agents disponibles">
        {connectors.map((connector) => {
          const selected = props.selected.includes(connector.id);
          const available = connector.health?.ok !== false;
          return (
            <button
              key={connector.id}
              type="button"
              className={`ws-agent-chip ${selected ? "ws-agent-chip--active" : ""}`}
              onClick={() => props.onToggle(connector.id)}
              disabled={!available || props.busy}
              title={connector.health?.detail ?? connector.kind}
              aria-pressed={selected}
            >
              <span className={`ws-status-dot ${available ? "ws-status-dot--ok" : "ws-status-dot--down"}`} />
              {connector.displayName}
            </button>
          );
        })}
        {connectors.length === 0 && (
          <span className="ws-composer__empty">
            Aucune IA disponible. Vérifie les CLI et leurs connexions dans Réglages.
          </span>
        )}
      </div>

      {(props.mode === "discussion" || props.mode === "debate") && (
        <div className="ws-composer__options">
          {props.mode === "discussion" && (
            <label>
              Nombre maximal de tours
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
                value={props.judgeId || selectedConnectors[0]?.id || ""}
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
        <span>Abonnements CLI uniquement · aucun appel API facturé par Boby</span>
        <span>Entrée pour envoyer · Maj+Entrée pour une nouvelle ligne</span>
      </div>
    </section>
  );
}
