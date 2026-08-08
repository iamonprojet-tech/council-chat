import { useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Send, Square, Users } from "lucide-react";

import type { ConnectorInfo, Mode } from "../../lib/types.ts";
import { MODE_LABEL } from "../../lib/modes.ts";

/**
 * Contrat compatible avec l'ancien Composer afin que la refonte reste
 * réversible et que App.tsx, ClaudeShell et les tests existants continuent de
 * fonctionner. Les commandes conservées servent uniquement au travail local :
 * /clear, /verify et /wo. Aucune commande API payante n'est exposée ici.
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
  onCommand?: (command: string, args?: string) => void;
}

const LOCAL_COMMAND = /^\/(clear|verify|wo)(?:\s+(.+))?$/i;

type ConnectorState = "ok" | "down" | "idle";

function connectorState(connector: ConnectorInfo): ConnectorState {
  if (!connector.health) return "idle";
  return connector.health.ok ? "ok" : "down";
}

export function WorkspaceComposer(props: WorkspaceComposerProps): React.ReactElement {
  const [text, setText] = useState("");
  const [settingContext, setSettingContext] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const connectors = useMemo(
    () => props.connectors.filter(
      (connector) => connector.enabled && connector.id !== "mock",
    ),
    [props.connectors],
  );

  const selectedConnectors = useMemo(
    () => connectors.filter((connector) => props.selected.includes(connector.id)),
    [connectors, props.selected],
  );

  const allSelected = connectors.length > 0
    && connectors.every((connector) => props.selected.includes(connector.id));
  const trimmedText = text.trim();
  const localCommand = trimmedText.match(LOCAL_COMMAND);
  const canSubmit = Boolean(trimmedText)
    && !props.busy
    && (Boolean(localCommand) || selectedConnectors.length > 0);

  useEffect(() => {
    if (props.mode !== "debate") return;
    if (selectedConnectors.some((connector) => connector.id === props.judgeId)) return;
    props.onJudge(selectedConnectors[0]?.id ?? "");
  }, [props.mode, props.judgeId, props.onJudge, selectedConnectors]);

  const submit = (): void => {
    const prompt = text.trim();
    if (!prompt || props.busy) return;

    const command = prompt.match(LOCAL_COMMAND);
    if (command && props.onCommand) {
      props.onCommand(command[1]!.toLowerCase(), command[2]?.trim());
    } else {
      if (selectedConnectors.length === 0) return;
      props.onSend(prompt);
    }

    setText("");
    textareaRef.current?.focus();
  };

  const chooseContext = async (): Promise<void> => {
    if (!props.onSetContext || settingContext) return;
    const path = window.prompt(
      "Chemin absolu du dossier ou fichier à utiliser comme contexte :",
      "",
    )?.trim();
    if (!path) return;

    setSettingContext(true);
    try {
      await props.onSetContext(path);
    } finally {
      setSettingContext(false);
      textareaRef.current?.focus();
    }
  };

  return (
    <section className="ws-composer" aria-label="Composer une mission pour le conseil">
      <div className="ws-composer__toolbar">
        <div className="ws-composer__mode">
          <span className="ws-composer__mode-label">Mode</span>
          <strong>{MODE_LABEL[props.mode] ?? props.mode}</strong>
          <span className="ws-composer__mode-label">· {selectedConnectors.length} IA</span>
        </div>

        <div className="ws-composer__toolbar-actions">
          {props.onSetContext && (
            <button
              type="button"
              className="ws-action ws-action--quiet"
              onClick={() => void chooseContext()}
              disabled={props.busy || settingContext}
              title="Associer un dossier ou fichier local à cette conversation"
            >
              <FolderOpen size={15} aria-hidden="true" />
              {settingContext ? "Contexte…" : "Contexte local"}
            </button>
          )}
          <button
            type="button"
            className="ws-action ws-action--quiet"
            onClick={props.onSelectCoreCouncil}
            disabled={props.busy || connectors.length === 0}
            title="Sélectionner Claude, Codex et Kimi lorsqu'ils sont disponibles"
          >
            <Users size={15} aria-hidden="true" /> Conseil principal
          </button>
          <button
            type="button"
            className={`ws-action ${allSelected ? "ws-action--selected" : "ws-action--quiet"}`}
            onClick={props.onSelectAll}
            disabled={props.busy || connectors.length === 0}
            aria-pressed={allSelected}
          >
            {allSelected ? "Désélectionner" : "Toutes les IA"}
          </button>
        </div>
      </div>

      <div className="ws-composer__agents" aria-label="IA disponibles">
        {connectors.map((connector) => {
          const selected = props.selected.includes(connector.id);
          const state = connectorState(connector);
          const available = state !== "down";
          return (
            <button
              key={connector.id}
              type="button"
              className={`ws-agent-chip ${selected ? "ws-agent-chip--active" : ""}`}
              onClick={() => props.onToggle(connector.id)}
              disabled={!available || props.busy}
              title={connector.health?.detail ?? `${connector.kind} · état non vérifié`}
              aria-pressed={selected}
            >
              <span className={`ws-status-dot ws-status-dot--${state}`} />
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
              Tours maximum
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
                  <option key={connector.id} value={connector.id}>
                    {connector.displayName}
                  </option>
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
            if (
              event.key === "Enter"
              && !event.shiftKey
              && !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder="Décris le résultat attendu, les contraintes et les critères de réussite…"
          rows={3}
          disabled={props.busy}
        />

        {props.busy && props.mode === "discussion" ? (
          <button
            type="button"
            className="ws-action ws-action--danger"
            onClick={props.onStop}
          >
            <Square size={15} aria-hidden="true" /> Arrêter
          </button>
        ) : (
          <button
            type="button"
            className="ws-action ws-action--primary"
            onClick={submit}
            disabled={!canSubmit}
          >
            <Send size={16} aria-hidden="true" /> Envoyer
          </button>
        )}
      </div>

      <div className="ws-composer__foot">
        <span>CLI abonnements et modèles locaux · aucun fournisseur API chargé</span>
        <span>Entrée pour envoyer · Maj+Entrée pour une nouvelle ligne</span>
      </div>
    </section>
  );
}
