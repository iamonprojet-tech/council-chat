import { useState } from "react";

interface Props {
  contextPath: string | null;
  busy: boolean;
  onSet: (path: string) => Promise<string | null>;
  onClear: () => Promise<void>;
}

export function ContextBar(props: Props): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState("");
  const { contextPath, busy } = props;

  const commit = async (): Promise<void> => {
    const v = val.trim();
    if (!v) return;
    if (await props.onSet(v)) return;
    setVal("");
    setEditing(false);
  };

  if (contextPath && !editing) {
    return (
      <div className="contextbar contextbar--on">
        <span className="contextbar__icon">📁</span>
        <span className="contextbar__label">Contexte</span>
        <code className="contextbar__path">{contextPath}</code>
        <span className="contextbar__tag">outils lecture actifs</span>
        <span className="appbar__spacer" />
        <button
          className="btn btn--sm"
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
      <div className="contextbar contextbar--editing">
        <span className="contextbar__icon">📁</span>
        <input
          autoFocus
          placeholder="/Users/sami/mon-projet (lecture seule)"
          value={val}
          disabled={busy}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void commit();
            else if (e.key === "Escape") {
              setEditing(false);
              setVal("");
            }
          }}
        />
        <button className="btn btn--sm" disabled={busy || !val.trim()} onClick={() => void commit()}>
          OK
        </button>
        <button
          className="btn btn--sm btn--ghost"
          onClick={() => {
            setEditing(false);
            setVal("");
          }}
        >
          annuler
        </button>
      </div>
    );
  }

  return (
    <div className="contextbar contextbar--empty">
      <span className="contextbar__icon">📁</span>
      <span className="contextbar__label">
        Contexte projet : <i>aucun</i>
      </span>
      <span className="appbar__spacer" />
      <button className="btn btn--sm" onClick={() => setEditing(true)} disabled={busy}>
        définir un dossier
      </button>
    </div>
  );
}
