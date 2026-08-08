import { useMemo, useRef, useState } from "react";
import { Send, Square, Users } from "lucide-react";

import type { ConnectorInfo, Mode } from "../../lib/types.ts";
import { MODE_LABEL } from "../../lib/modes.ts";

/**
 * Contrat compatible avec l'ancien Composer pour permettre une migration sans
 * casser App.tsx. Les callbacks de commandes/contexte sont gardés en option,
 * mais le nouvel espace de travail n'affiche plus les raccourcis API/coût et
 * autres commandes expérimentales.
 */
export interface WorkspaceComposerProps {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSelectAllStrict: () => void;
  onSelectCoreCouncil: () => void;
  onJudge: (id: string) => void;
  onSend: (text: string) => void;
  onMaxRounds: (rounds: number) => void;
  onStop: () => void;
  onSetContext?: (path: string) => Promise<void>;
  onCommand?: (cmd: string, args?: string) => void;
}

export function WorkspaceComposer(props: WorkspaceComposerProps): React.ReactElement {
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const connectors = useMemo(
    () => props.connectors.filter((connector) => connector.enabled),
    [props.connectors],
  );
  const selectedConnectors = useMemo(
    () => connectors.filter((connector) => props.selected.includes(connector.id)),
    [connectors, props.selected],
  );
  const allSelected = connectors.length > 0
    && connectors.every((connector) => props.selected.includes(connector.id));

  const submit = (): void => {
    const prompt = text.trim();
    if (!prompt || props.busy || props.selected.length === 0) return;
    props.onSend(prompt);
    setText("");
  };

  return (
    <section className="ws-composer" aria-label="Composer une mission pour le conseil">
      <div className="ws-composer__toolbar">
        <div className="ws-composer__mode">
          <span className="ws-composer__mode-label">Mode</span>
          <strong>{MODE_LABEL[props.mode] ?? props.mode}</strong>
        </div>

        <div className="ws-composer__toolbar-actions">
          <button
            type="button"
            className="ws-action ws-action--quiet"
            onClick={props.onSelectCoreCouncil}
            disabled={props.busy}
            title="Sélectionner Claude, Codex, Kimi et Gemini lorsqu'ils sont disponibles"
          >
            <Users size={15} aria-hidden="true" /> Conseil principal
          </button>
          <button
            type="button"
            className={`ws-action ws-action--quiet ${allSelected ? "ws-action--selected" : ""}`}
            onClick={props.onSelectAll}
            disabled={props.busy || connectors.length === 0}
          >
            Tous
          </button>
        </div>
      </div>

      <div className="ws-composer__agents" aria-label="Agents sélectionnés">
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
            >
              <span className={`ws-status-dot ${available ? "ws-status-dot--ok" : "ws-status-dot--down"}`} />
              {connector.displayName}
            </button>
          );
        })}
        {connectors.length === 0 && (
          <span className="ws-composer__empty">Aucune IA disponible. Vérifie les CLI dans Réglages.</span>
        )}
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
