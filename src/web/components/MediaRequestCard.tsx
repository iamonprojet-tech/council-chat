// Carte « Créer cette photo ? » sous la réponse d'une IA : l'accord se donne ici, un clic par création.
// Sans clé : une phrase et un bouton pour l'ajouter. Pendant la création, l'écran suit l'état côté serveur.

import { useEffect, useState } from "react";
import type { Message } from "../lib/types.ts";
import { MediaKeyDialog, useMediaKey } from "./MediaKey.tsx";

interface Req { kind: "image" | "video"; prompt?: string; state: "ask" | "running" | "done" | "declined"; error?: string }
const COST = { image: "environ 1 centime", video: "quelques dizaines de centimes" };

export function MediaRequestCard({ m }: { m: Message }): React.ReactElement | null {
  const req = (m.meta as { media_request?: Req }).media_request;
  const { configured, setConfigured } = useMediaKey();
  const [state, setState] = useState<Req["state"]>(req?.state ?? "ask");
  const [error, setError] = useState<string | null>(req?.error ?? null);
  const [dialog, setDialog] = useState(false);
  const base = `/api/conversations/${encodeURIComponent(m.conversation_id)}/media/${encodeURIComponent(m.id)}`;
  useEffect(() => {
    if (state !== "running") return;
    const t = setInterval(() => void fetch(base, { credentials: "same-origin" }).then((r) => r.json()).then((b: { state?: Req["state"]; error?: string | null }) => {
      if (b.state && b.state !== "running") { setState(b.state); setError(b.error ?? null); }
    }).catch(() => undefined), 3000);
    return () => clearInterval(t);
  }, [state, base]);
  if (!req || state === "done" || state === "declined") return null;
  const word = req.kind === "image" ? "photo" : "vidéo";
  const answer = async (decision: "approved" | "denied"): Promise<void> => {
    setError(null);
    const r = await fetch(`${base}/approve`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision }) }).catch(() => null);
    const b = (await r?.json().catch(() => null)) as { state?: Req["state"]; code?: string; error?: string } | null;
    if (r?.ok && b?.state) setState(b.state);
    else if (b?.code === "no_key") setConfigured(false);
    else setError(b?.error ?? "La demande n'est pas partie. Réessayez.");
  };
  return (
    <section className="media-ask" aria-label={`Créer cette ${word}`}>
      {state === "running" ? <p role="status">Création de votre {word} en cours… {req.kind === "video" ? "Cela peut prendre quelques minutes." : "Quelques secondes."}</p>
        : configured === false ? <>
          <p>Pour créer une vraie {word}, il faut d'abord ajouter une clé du service d'images (une seule fois).</p>
          <button type="button" className="media-ask__go" onClick={() => setDialog(true)}>Ajouter ma clé</button>
        </> : <>
          <p>Créer cette {word} ? Cela coûte {COST[req.kind]}, payé sur votre compte fal.ai.</p>
          {req.prompt && <p className="media-ask__prompt">Description envoyée au service : « {req.prompt.length > 240 ? `${req.prompt.slice(0, 240)}…` : req.prompt} »</p>}
          <div className="media-ask__row">
            <button type="button" className="media-ask__go" disabled={configured === null} onClick={() => void answer("approved")}>Créer la {word}</button>
            <button type="button" className="v2-quiet v2-quiet--sm" onClick={() => void answer("denied")}>Non merci</button>
          </div>
        </>}
      {error && <p className="wf-banner__err" role="alert">{error}</p>}
      <MediaKeyDialog open={dialog} configured={false} onDone={(c) => { setConfigured(c); setDialog(false); }} onClose={() => setDialog(false)} />
    </section>
  );
}
