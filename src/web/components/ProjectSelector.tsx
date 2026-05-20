import { useState } from "react";

export interface Project {
  id: string;
  name: string;
  root_path: string | null;
  color: string;
}

interface Props {
  projects: Project[];
  current: Project | null;
  onSwitch: (project: Project) => void;
  onCreate: (name: string, rootPath: string) => Promise<void>;
}

export function ProjectSelector(props: Props): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    try {
      await props.onCreate(n, rootPath.trim());
      setName("");
      setRootPath("");
      setCreating(false);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="proj-selector">
      <button
        className="proj-selector__btn"
        onClick={() => setOpen((o) => !o)}
        title={props.current?.root_path ?? "Aucun projet actif"}
      >
        <span
          className="proj-selector__dot"
          style={{ background: props.current?.color ?? "#7c9cff" }}
        />
        <span className="proj-selector__name">
          {props.current?.name ?? "— aucun projet —"}
        </span>
        <span className="proj-selector__caret">▾</span>
      </button>

      {open && (
        <div className="proj-selector__menu">
          {props.projects.length === 0 && !creating && (
            <div className="proj-selector__empty">
              Aucun projet — crée-en un pour commencer.
            </div>
          )}

          {!creating && props.projects.map((p) => (
            <button
              key={p.id}
              className={`proj-selector__item ${props.current?.id === p.id ? "proj-selector__item--active" : ""}`}
              onClick={() => {
                props.onSwitch(p);
                setOpen(false);
              }}
            >
              <span className="proj-selector__dot" style={{ background: p.color }} />
              <span className="proj-selector__item-name">{p.name}</span>
              {p.root_path && (
                <span className="proj-selector__item-path">{p.root_path}</span>
              )}
            </button>
          ))}

          {!creating && (
            <button
              className="proj-selector__create"
              onClick={() => setCreating(true)}
            >
              + Nouveau projet
            </button>
          )}

          {creating && (
            <div className="proj-selector__form">
              <input
                autoFocus
                placeholder="Nom du projet"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                  else if (e.key === "Escape") setCreating(false);
                }}
              />
              <input
                placeholder="Dossier racine (optionnel, sera contexte par défaut)"
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                disabled={busy}
              />
              <div className="proj-selector__form-actions">
                <button className="btn btn--primary btn--sm" disabled={busy || !name.trim()} onClick={() => void submit()}>
                  {busy ? "…" : "Créer"}
                </button>
                <button className="btn btn--sm btn--ghost" onClick={() => setCreating(false)}>
                  Annuler
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
