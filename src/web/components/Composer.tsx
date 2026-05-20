import { useRef, useState } from "react";
import type { Attachment, ConnectorInfo, Mode } from "../lib/types.ts";
import { api } from "../lib/api.ts";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  attachments: Attachment[];
  uploadingCount: number;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onJudge: (id: string) => void;
  onSend: (text: string) => void;
  onMaxRounds: (n: number) => void;
  onStop: () => void;
  onAttach: (files: File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => void;
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return bytes + " o";
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " Ko";
  return (bytes / (1024 * 1024)).toFixed(1) + " Mo";
}

function AttachmentChip({
  att,
  onRemove,
}: {
  att: Attachment;
  onRemove: () => void;
}): React.ReactElement {
  const icon = att.kind === "image" ? "🖼" : att.kind === "pdf" ? "📄" : "📝";
  return (
    <div className="att-chip" data-kind={att.kind} title={`${att.filename} · ${fileSize(att.size_bytes)}`}>
      {att.kind === "image" ? (
        <img
          className="att-chip__thumb"
          src={api.attachmentUrl(att.id, true)}
          alt={att.filename}
        />
      ) : (
        <span className="att-chip__icon">{icon}</span>
      )}
      <div className="att-chip__meta">
        <div className="att-chip__name">{att.filename}</div>
        <div className="att-chip__sub">
          {att.kind === "pdf" && att.text_excerpt ? `${fileSize(att.size_bytes)} · texte extrait` :
           att.kind === "pdf" ? `${fileSize(att.size_bytes)} · pdf` :
           att.kind === "text" ? `${fileSize(att.size_bytes)} · texte` :
           fileSize(att.size_bytes)}
        </div>
      </div>
      <button className="att-chip__remove" onClick={onRemove} title="Retirer" type="button">
        ✕
      </button>
    </div>
  );
}

export function Composer(props: Props): React.ReactElement {
  const { connectors, selected, mode, judgeId, busy, maxRounds, attachments, uploadingCount } = props;
  const [text, setText] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounter = useRef(0);

  const send = (): void => {
    const t = text.trim();
    // Audit Codex P2 : ne JAMAIS envoyer pendant qu'un upload est en
    // cours, sinon l'attachment arrive après le payload WebSocket et l'IA
    // reçoit le prompt sans le fichier. L'attachment se retrouve alors
    // "pending" pour le message suivant — comportement perdu.
    if (uploadingCount > 0) return;
    // On accepte d'envoyer si on a un texte OU au moins un attachment.
    if ((!t && attachments.length === 0) || busy || selected.length === 0) return;
    props.onSend(t);
    setText("");
  };

  const onFilesPicked = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    await props.onAttach(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const allOn = connectors.length > 0 && connectors.every((c) => selected.includes(c.id));
  const selectedConnectors = connectors.filter((c) => selected.includes(c.id));

  return (
    <div
      className={`composer ${dragOver ? "composer--dragover" : ""}`}
      onDragEnter={(e) => {
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
          dragCounter.current++;
          setDragOver(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
      }}
      onDragLeave={() => {
        dragCounter.current--;
        if (dragCounter.current <= 0) {
          dragCounter.current = 0;
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          dragCounter.current = 0;
          setDragOver(false);
          void onFilesPicked(e.dataTransfer.files);
        }
      }}
    >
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

      {(attachments.length > 0 || uploadingCount > 0) && (
        <div className="att-chips">
          {attachments.map((a) => (
            <AttachmentChip
              key={a.id}
              att={a}
              onRemove={() => props.onRemoveAttachment(a.id)}
            />
          ))}
          {uploadingCount > 0 && (
            <div className="att-chip att-chip--uploading">
              <span className="att-chip__icon">⏳</span>
              <div className="att-chip__meta">
                <div className="att-chip__name">Upload en cours…</div>
                <div className="att-chip__sub">{uploadingCount} fichier(s)</div>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="composer__row">
        <button
          className="composer__attach-btn"
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Joindre un fichier (image / PDF / texte)"
          disabled={busy}
        >
          📎
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept="image/*,application/pdf,.md,.markdown,.txt,.csv,.json,.xml,.js,.ts,.tsx,.jsx,.css,.html,.py,.go,.rs,.sh"
          onChange={(e) => void onFilesPicked(e.target.files)}
        />
        <textarea
          className="composer__input"
          placeholder="Écris au conseil…  (Entrée = envoyer · Maj+Entrée = nouvelle ligne · glisse un fichier)"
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
          disabled={
            busy || selected.length === 0 ||
            uploadingCount > 0 ||
            (!text.trim() && attachments.length === 0)
          }
          onClick={send}
          title={uploadingCount > 0 ? "Upload en cours, patiente…" : undefined}
        >
          {busy ? "…" : uploadingCount > 0 ? "⏳" : "Envoyer"}
        </button>
        {mode === "discussion" && busy && (
          <button className="btn btn--danger" onClick={props.onStop}>
            Stop
          </button>
        )}
      </div>
      <div className="composer__hint">
        {selected.length} participant(s) · mode {mode}
        {attachments.length > 0 && ` · ${attachments.length} pièce(s) jointe(s)`}
        {selected.length === 0 && " · sélectionne au moins une IA"}
      </div>

      {dragOver && (
        <div className="composer__drop-overlay">
          <div className="composer__drop-msg">
            Dépose tes fichiers ici
            <div className="composer__drop-hint">image · pdf · texte · code (10 Mo max)</div>
          </div>
        </div>
      )}
    </div>
  );
}
