import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api.ts";
import type { ProjectBuild } from "../../server/projects/builds.ts";

const LABELS: Record<ProjectBuild["status"], string> = {
  running: "Construction en cours", stopping: "Arrêt demandé — vérification en cours",
  succeeded: "Construction réussie", failed: "Construction échouée", cancelled: "Construction arrêtée",
  interrupted: "Construction interrompue au redémarrage", unconfirmed: "Construction non validée",
};

/** Propose la demande dans une discussion rattachée à la fiche qui l’a initiée. */
function askInDiscussion(projectId: string, name: string, description?: string | null): void {
  window.dispatchEvent(new CustomEvent("boby:demande", { cancelable: true, detail: {
    projectId,
    text: `Crée-moi le projet « ${name} » : un site complet, prêt à être vu.${description ? `\n\nVoici sa description :\n${description}` : ""}`, reply: () => undefined, expired: () => false,
  } }));
}

export function ProjectBuildPanel({ projectId, preparing, name, description }: { projectId: string; preparing: boolean; name?: string; description?: string | null }) {
  const [build, setBuild] = useState<ProjectBuild | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [discussionAvailable, setDiscussionAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<Array<Pick<ProjectBuild, "id" | "created_at" | "artifact_bytes">>>([]);
  const [readError, setReadError] = useState<string | null>(null);
  const requestKey = useRef<string | null>(null);
  const active = build != null && (build.status === "running" || build.status === "stopping");

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      let shouldPoll = active;
      try {
        const [result, saved] = await Promise.all([api.latestProjectBuild(projectId), api.projectBuildArtifacts(projectId)]);
        if (cancelled) return;
        if (!result.ok) { setReadError(result.error ?? "État de construction indisponible."); shouldPoll = true; }
        else { setReadError(null); setBuild(result.build); setLoaded(true); shouldPoll = result.build != null && (result.build.status === "running" || result.build.status === "stopping"); }
        if (saved.ok) setArtifacts(saved.artifacts);
        else { setReadError(saved.error ?? "Résultats conservés indisponibles."); shouldPoll = true; }
      } catch (error) { if (!cancelled) setReadError(String(error)); shouldPoll = true; }
      if (!cancelled && shouldPoll) timer = setTimeout(refresh, 2000);
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [projectId, active, build?.id]);

  const start = async () => {
    if (busy) return;
    setBusy(true); setError(null); setDiscussionAvailable(false); setPreview(null);
    if (requestKey.current === null) {
      requestKey.current = crypto.randomUUID();
    }
    try {
      const result = await api.startProjectBuild(projectId, requestKey.current);
      if (!result.ok) {
        setError(result.error ?? "Construction refusée.");
        setDiscussionAvailable(result.code === "sandbox_unavailable");
      }
      else { setBuild(result.build); requestKey.current = null; }
    } catch (error) { setError(`Connexion interrompue. Réessayez pour retrouver la même demande : ${String(error)}`); }
    finally { setBusy(false); }
  };
  const stop = async () => {
    if (!build) return;
    setBusy(true); setError(null); setDiscussionAvailable(false);
    try {
      const result = await api.stopProjectBuild(projectId, build.id);
      if (result.ok) setBuild(result.build);
      else setError(result.error ?? "Arrêt non confirmé.");
    } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  };
  const base = (id: string) => `/api/projects/${encodeURIComponent(projectId)}/builds/${encodeURIComponent(id)}`;
  return <section className="space-y-3 rounded-xl border border-border p-4" aria-label="Construction du site">
    <div className="flex items-center justify-between gap-3">
      <div><h4 className="font-semibold">Construire et voir le résultat</h4>
        <p className="text-xs text-muted">Aperçu HTML/CSS et fichiers exportables. Les scripts restent désactivés dans l’aperçu.</p></div>
      {active ? <button className="btn btn--sm btn--danger" disabled={busy || (build != null && build.status === "stopping")} onClick={() => void stop()}>Arrêter</button>
        : <button className="btn btn--sm btn--primary" disabled={busy || !loaded || preparing} onClick={() => void start()}>{busy ? "Lancement…" : "Construire"}</button>}
    </div>
    {preparing && <p className="text-sm text-muted">La préparation des fichiers doit se terminer avant la construction.</p>}
    {readError && <p role="alert" className="text-sm text-red">{readError} Nouvelle lecture automatique en cours.</p>}
    {error && <p role="alert" className="text-sm text-red">{error}</p>}
    {error && discussionAvailable && <div className="space-y-2!">
      <p className="text-sm">Sur cet ordinateur, cet écran ne peut pas construire. Une de vos IA peut le faire dans une discussion : vous verrez le résultat dans le fil.</p>
      {name && <button className="btn btn--sm btn--primary" onClick={() => askInDiscussion(projectId, name, description)}>Construire dans une discussion</button>}
    </div>}
    {build && <>
      <p role="status" className="text-sm font-medium">{LABELS[build.status]}</p>
      {build.error && <p className="text-sm text-red">{build.error}</p>}
      {(build.stdout || build.stderr || active) && <details open={active}>
        <summary className="text-sm cursor-pointer">Journal de construction{build.truncated ? " (limite atteinte)" : ""}</summary>
        <pre aria-label="Sortie de construction" className="text-xs bg-cc-bg-deep rounded-lg p-3 max-h-48 overflow-auto whitespace-pre-wrap">{build.stdout || "En attente de sortie…"}{build.stderr ? `\n${build.stderr}` : ""}</pre>
      </details>}

    </>}
    {artifacts.length > 0 && <details open className="space-y-3">
      <summary className="text-sm font-semibold cursor-pointer">Résultats conservés ({artifacts.length})</summary>
      {artifacts.map((artifact) => <div className="flex gap-3 items-center flex-wrap border-t border-border pt-3" key={artifact.id}>
        <span className="text-xs text-muted">{new Date(artifact.created_at).toLocaleString("fr-FR")} · {Math.ceil(artifact.artifact_bytes / 1024)} Ko</span>
        <button className="btn btn--sm" onClick={() => setPreview(preview === artifact.id ? null : artifact.id)}>{preview === artifact.id ? "Masquer l’aperçu" : "Voir l’aperçu"}</button>
        <a className="btn btn--sm" href={`${base(artifact.id)}/download`} download>Télécharger le site construit (ZIP)</a>
        <button className="text-xs text-muted underline" disabled={busy} onClick={async () => {
          setBusy(true); setError(null); setDiscussionAvailable(false);
          try {
            const result = await api.deleteProjectBuildArtifact(projectId, artifact.id);
            if (result.ok) { setArtifacts((rows) => rows.filter((row) => row.id !== artifact.id)); if (preview === artifact.id) setPreview(null); }
            else setError(result.error ?? "Suppression refusée.");
          } catch (error) { setError(String(error)); } finally { setBusy(false); }
        }}>Supprimer cet export</button>
      </div>)}
      {preview && <iframe title="Aperçu statique du site" sandbox="allow-same-origin" referrerPolicy="no-referrer"
        src={`${base(preview)}/preview/index.html`} className="w-full h-96 rounded-lg border border-border bg-white" />}
    </details>}
  </section>;
}
