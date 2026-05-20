import { useState } from "react";
import type { GenerateResult } from "../lib/api.ts";

export interface ExecState {
  runId: string;
  status: "queued" | "running" | "done" | "error";
  logs: { stream: string; line: string }[];
}

interface Props {
  generating: boolean;
  result: GenerateResult | null;
  woStatus: string;
  exec: ExecState | null;
  onGenerate: (projectPath: string, executor: string) => void;
  onDecide: (d: "approved" | "rejected") => void;
  onRun: () => void;
  onCancel: () => void;
  onClose: () => void;
}

export function WorkOrderPanel(props: Props): React.ReactElement {
  const [projectPath, setProjectPath] = useState("");
  const [executor, setExecutor] = useState("claude-code");
  const { result, woStatus, exec } = props;
  const wo = result?.workOrder;

  return (
    <div className="drawer">
      <div className="drawer__head">
        Work order &amp; exécution
        <span className="appbar__spacer" />
        <button className="drawer__close" onClick={props.onClose}>
          ×
        </button>
      </div>
      <div className="drawer__body">
        <div className="section-title">1 · Générer depuis la conversation</div>
        <div className="field">
          <label>Dossier projet cible (project_path)</label>
          <input
            placeholder="/Users/sami/council-chat/examples/test-project"
            value={projectPath}
            onChange={(e) => setProjectPath(e.target.value)}
          />
        </div>
        <div className="field">
          <label>Exécutant</label>
          <select value={executor} onChange={(e) => setExecutor(e.target.value)}>
            <option value="claude-code">Claude Code</option>
            <option value="codex">Codex</option>
            <option value="gemini">Gemini</option>
          </select>
        </div>
        <button
          className="btn btn--primary"
          disabled={props.generating}
          onClick={() => props.onGenerate(projectPath.trim(), executor)}
        >
          {props.generating ? "Génération…" : "Générer le work order"}
        </button>

        {result && !result.ok && (
          <div className="note note--warn">
            Génération invalide :
            <br />
            {(result.errors ?? []).join(" · ")}
            {result.raw && (
              <details style={{ marginTop: 6 }}>
                <summary>réponse brute</summary>
                <div className="wo-json">{result.raw}</div>
              </details>
            )}
          </div>
        )}

        {wo && (
          <>
            <div className="section-title">
              2 · Work order{" "}
              <span className={`wo-status wo-status--${woStatus || "draft"}`}>
                {woStatus || "draft"}
              </span>
            </div>
            <div className="wo-json">{JSON.stringify(wo, null, 2)}</div>
            <div className="note">
              Validation humaine obligatoire avant toute exécution.
            </div>
            <div className="row-actions">
              <button
                className="btn"
                disabled={woStatus === "approved" || woStatus === "rejected"}
                onClick={() => props.onDecide("approved")}
              >
                ✓ Approuver
              </button>
              <button
                className="btn"
                disabled={woStatus === "approved" || woStatus === "rejected"}
                onClick={() => props.onDecide("rejected")}
              >
                ✗ Rejeter
              </button>
            </div>

            {woStatus === "approved" && (
              <>
                <div className="section-title">3 · Déléguer l'exécution</div>
                <div className="note">
                  Exécutant : <b>{wo.executor}</b> — fixé à la génération du work
                  order et couvert par ton approbation.
                </div>
                <button className="btn btn--primary" onClick={props.onRun}>
                  {wo.executor === "codex"
                    ? "Send to Codex"
                    : wo.executor === "gemini"
                      ? "Send to Gemini"
                      : "Send to Claude Code"}
                </button>
              </>
            )}
          </>
        )}

        {exec && (
          <>
            <div className="section-title">
              Exécution{" "}
              <span className={`wo-status wo-status--${exec.status === "done" ? "approved" : exec.status === "error" ? "rejected" : "draft"}`}>
                {exec.status}
              </span>
            </div>
            {(exec.status === "running" || exec.status === "queued") && (
              <button className="btn btn--sm" onClick={props.onCancel}>
                Annuler l'exécution
              </button>
            )}
            <div className="logbox">
              {exec.logs.length === 0 && "En attente de logs…"}
              {exec.logs.map((l, i) => (
                <div key={i} className={`log--${l.stream}`}>
                  {l.line}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
