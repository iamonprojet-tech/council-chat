// « Arrêter » d'une tâche autonome ou d'une mission en cours, avec confirmation sur place :
// le travail déjà fait reste fait, seule la suite est coupée (POST /api/{agentic,engine}/runs/:id/stop).

import { useState } from "react";
import { Square } from "lucide-react";
import { api } from "../lib/api.ts";

export function StopRunButton({ kind, id, onDone }: { kind: "agentic" | "engine"; id: string; onDone: () => void }): React.ReactElement {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const stop = async (): Promise<void> => {
    setBusy(true);
    const r = await api.stopRun(kind, id).catch((): { ok?: boolean; confirmed?: boolean; error?: string } => ({ ok: false, error: "le serveur ne répond pas" }));
    setBusy(false);
    setAsking(false);
    if (r.ok === true) {
      setMessage(r.confirmed === false ? "Arrêt demandé : le travail s'arrête à la fin de l'action en cours." : null);
      onDone();
    } else {
      setMessage(`L'arrêt n'a pas abouti : ${r.error ?? "réponse inattendue"}.`);
    }
  };
  return (
    <div className="wf-banner__actions">
      {!asking && (
        <button type="button" className="btn btn--xs" style={{ display: "inline-flex", alignItems: "center", gap: 6 }} onClick={() => { setMessage(null); setAsking(true); }}>
          <Square size={14} aria-hidden="true" /> Arrêter
        </button>
      )}
      {asking && (
        <span role="group" aria-label="Confirmer l'arrêt" style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span>Arrêter ce travail ? Ce qui est déjà fait reste fait.</span>
          <button type="button" className="btn btn--xs" disabled={busy} onClick={() => void stop()}>{busy ? "Arrêt…" : "Oui, arrêter"}</button>
          <button type="button" className="btn btn--xs" disabled={busy} onClick={() => setAsking(false)}>Non, continuer</button>
        </span>
      )}
      {message && <span role="alert">{message}</span>}
    </div>
  );
}
