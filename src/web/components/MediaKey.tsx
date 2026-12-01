// « Images et vidéos » : l'utilisateur colle une seule clé (service fal.ai). Elle part dans le coffre de l'ordinateur,
// jamais dans la base. Un même écran sert aux réglages et à la carte « Ajouter ma clé » du fil.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AppDialog } from "./AppDialog.tsx";

const call = (method: string, body?: unknown) => fetch("/api/media-key", {
  method, credentials: "same-origin", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
}).then(async (r) => ({ ok: r.ok, body: (await r.json().catch(() => ({}))) as { configured?: boolean; error?: string } }));

// État partagé : toutes les cartes du fil (et les réglages) voient en même temps qu'une clé vient d'être ajoutée.
let known: boolean | null = null;
const watchers = new Set<(v: boolean | null) => void>();
const publish = (v: boolean | null): void => { known = v; watchers.forEach((w) => w(v)); };

/** Clé enregistrée ou non (`null` tant que la réponse n'est pas là). */
export function useMediaKey(): { configured: boolean | null; setConfigured: (v: boolean) => void } {
  const [configured, setLocal] = useState<boolean | null>(known);
  useEffect(() => {
    watchers.add(setLocal);
    void call("GET").then((r) => { if (r.ok) publish(r.body.configured === true); }).catch(() => undefined);
    return () => { watchers.delete(setLocal); };
  }, []);
  return { configured, setConfigured: publish };
}

export function MediaKeyDialog({ open, configured, onDone, onClose }: { open: boolean; configured: boolean; onDone: (configured: boolean) => void; onClose: () => void }): React.ReactElement {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    setBusy(true); setError(null);
    const r = await call("PUT", { key }).catch(() => null);
    setBusy(false);
    if (r?.ok) { setKey(""); onDone(true); } else setError(r?.body.error ?? "L'enregistrement a échoué. Réessayez.");
  };
  const remove = async (): Promise<void> => {
    setBusy(true);
    const r = await call("DELETE").catch(() => null);
    setBusy(false);
    if (r?.ok) onDone(false); else setError("Impossible de retirer la clé pour l'instant.");
  };
  // Hors du fil : un ancêtre animé y retiendrait la boîte dans sa colonne (même raison que l'aperçu agrandi, MessageFiles.tsx).
  return createPortal(
    <AppDialog open={open} title="Images et vidéos" confirmLabel={busy ? "Enregistrement…" : configured ? "Remplacer la clé" : "Enregistrer ma clé"} cancelLabel="Fermer" busy={busy}
      confirmDisabled={key.trim().length < 8} onConfirm={() => void save()} onCancel={onClose}
      description="Pour créer de vraies photos et vidéos, boby passe par un service nommé fal.ai. Vous payez ce service directement, à chaque création, et boby vous demande toujours l'accord avant.">
      <ol className="media-key__steps">
        <li>Créez un compte sur <a href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer">fal.ai/dashboard/keys</a> et ajoutez un peu de crédit.</li>
        <li>Demandez une nouvelle clé, puis copiez-la.</li>
        <li>Collez-la ici. Elle reste sur cet ordinateur, dans le coffre de votre Mac.</li>
      </ol>
      <label className="field" htmlFor="media-key-input">Votre clé fal.ai</label>
      <input id="media-key-input" data-dialog-autofocus type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)}
        placeholder={configured ? "Une clé est déjà enregistrée" : "Collez la clé ici"} />
      {configured && <p className="media-key__ok" role="status">Une clé est enregistrée. <button type="button" className="v2-quiet v2-quiet--sm" onClick={() => void remove()} disabled={busy}>La retirer</button></p>}
      {error && <p className="wf-banner__err" role="alert">{error}</p>}
    </AppDialog>,
    document.querySelector(".bclaude") ?? document.body,
  );
}

/** Bloc des réglages : dit où en est la clé et ouvre l'écran. */
export function MediaKeySettings(): React.ReactElement {
  const { configured, setConfigured } = useMediaKey();
  const [open, setOpen] = useState(false);
  return (
    <div className="media-key">
      <p className="note">{configured ? "Photos et vidéos réalistes : prêtes. Boby vous demande l'accord avant chaque création." : "Ajoutez une clé pour que boby crée de vraies photos et vidéos dans vos discussions."}</p>
      <button type="button" className="btn btn--sm" onClick={() => setOpen(true)}>{configured ? "Gérer ma clé" : "Ajouter ma clé"}</button>
      <MediaKeyDialog open={open} configured={configured === true} onDone={(c) => { setConfigured(c); setOpen(false); }} onClose={() => setOpen(false)} />
    </div>
  );
}
