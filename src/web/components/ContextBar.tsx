import { useState } from "react";

interface Props {
  contextPath: string | null;
  busy: boolean;
  onSet: (path: string) => Promise<void>;
  onClear: () => Promise<void>;
}

export function ContextBar(props: Props): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState("");
  const { contextPath, busy } = props;

  const commit = async (): Promise<void> => {
    const v = val.trim();
    if (!v) return;
    await props.onSet(v);
    setVal("");
    setEditing(false);
  };

  if (contextPath && !editing) {
    return (
      <div
        className="flex items-center justify-between gap-3 px-4 py-2.5 border-b transition-colors flex-shrink-0"
        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="flex items-center gap-2.5 min-w-0 text-[13px]" style={{ color: "var(--fg-muted)" }}>
          <span className="text-base leading-none select-none">📁</span>
          <span className="font-medium shrink-0">Contexte :</span>
          <code
            className="px-2 py-0.5 rounded font-mono text-[12px] truncate max-w-[200px] sm:max-w-[450px]"
            style={{ background: "var(--surface-2)", color: "var(--fg)", border: "1px solid var(--border)" }}
          >
            {contextPath}
          </code>
          <span
            className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold"
            style={{
              background: "color-mix(in oklch, var(--primary) 12%, transparent)",
              color: "var(--primary)",
            }}
          >
            outils lecture actifs
          </span>
        </div>
        <button
          className="shrink-0 text-[12px] px-3 h-7 rounded-md border ring-primary lift transition-colors"
          style={{ borderColor: "var(--border)", color: "var(--fg)", background: "var(--surface-2)" }}
          disabled={busy}
          onClick={() => props.onClear()}
        >
          retirer
        </button>
      </div>
    );
  }

  if (editing) {
    return (
      <div
        className="flex items-center gap-3 px-4 py-2.5 border-b flex-shrink-0"
        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
      >
        <span className="text-base leading-none select-none">📁</span>
        <input
          autoFocus
          placeholder="/Users/sami/mon-projet (lecture seule)"
          value={val}
          disabled={busy}
          onChange={(e) => setVal(e.target.value)}
          className="flex-1 bg-[var(--surface-2)] text-[var(--fg)] border rounded-md px-3 py-1 text-[13px] font-mono outline-none"
          style={{ borderColor: "var(--border-strong)" }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void commit();
            else if (e.key === "Escape") {
              setEditing(false);
              setVal("");
            }
          }}
        />
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            className="text-[12px] px-3 h-7 rounded-md font-medium text-[var(--primary-fg)] ring-primary lift"
            style={{ background: "var(--primary)" }}
            disabled={busy || !val.trim()}
            onClick={() => void commit()}
          >
            OK
          </button>
          <button
            className="text-[12px] px-3 h-7 rounded-md border ring-primary lift transition-colors"
            style={{ borderColor: "var(--border)", color: "var(--fg-muted)", background: "transparent" }}
            onClick={() => {
              setEditing(false);
              setVal("");
            }}
          >
            annuler
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex items-center justify-between gap-3 px-4 py-2.5 border-b flex-shrink-0"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <div className="flex items-center gap-2.5 text-[13px]" style={{ color: "var(--fg-muted)" }}>
        <span className="text-base leading-none select-none">📁</span>
        <span>
          Contexte projet : <em className="italic" style={{ color: "var(--fg-subtle)" }}>aucun</em>
        </span>
      </div>
      <button
        className="shrink-0 text-[12px] px-3 h-7 rounded-md border ring-primary lift transition-colors"
        style={{ borderColor: "var(--border)", color: "var(--fg)", background: "var(--surface-2)" }}
        onClick={() => setEditing(true)}
        disabled={busy}
      >
        définir un dossier
      </button>
    </div>
  );
}
