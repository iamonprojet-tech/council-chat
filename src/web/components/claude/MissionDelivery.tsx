// Fin d'une mission du mode Projet, dans la conversation : ce qui a été livré, puis deux
// gestes — appliquer au projet (ou refuser), et ouvrir le dossier. Avant, le message de fin
// renvoyait vers des routes d'API.
import { useEffect, useState } from "react";
import { Check, FolderOpen, X } from "lucide-react";
import { api, type MissionDeliveryInfo } from "../../lib/api.ts";

export function MissionDelivery({ runId }: { runId: string }): React.ReactElement | null {
  const [d, setD] = useState<MissionDeliveryInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    const r = await api.missionDelivery(runId).catch(() => null);
    if (r?.ok) setD(r.delivery);
  };
  useEffect(() => { void load(); }, [runId]);

  if (!d) return null;
  const unverified = d.verification !== "verified";
  const blocked = d.councilVerdict === "BLOCK";

  const apply = async (): Promise<void> => {
    setBusy(true); setNote(null);
    try {
      if (d.status === "pending") {
        const a = await api.approvePatch(d.patchId);
        if (!a.ok) { setNote(a.error ?? "Approbation refusée."); return; }
      }
      const r = await api.applyPatch(d.patchId, unverified);
      setNote(r.ok ? null : (r.error ?? "Application refusée."));
    } finally { setBusy(false); await load(); }
  };
  const reject = async (): Promise<void> => {
    setBusy(true); setNote(null);
    try { const r = await api.rejectPatch(d.patchId); if (!r.ok) setNote(r.error ?? "Refus impossible."); }
    finally { setBusy(false); await load(); }
  };
  const reveal = async (): Promise<void> => {
    const r = await api.revealProject(d.projectId);
    if (!r.ok) setNote(r.path ? `Dossier : ${r.path}` : (r.error ?? "Dossier inaccessible."));
  };

  const box = { border: "1px solid var(--border)", borderRadius: 8, padding: "12px 14px", margin: "8px 0 16px", display: "grid", gap: 8 } as const;
  return (
    <section style={box} aria-label="Livraison de la mission">
      {d.applied ? (
        <>
          <strong><Check size={14} aria-hidden="true" /> Appliqué au projet « {d.projectName} »</strong>
          <code style={{ fontSize: 12, wordBreak: "break-all" }}>{d.projectPath}</code>
          <div><button type="button" className="v2-btn" onClick={() => void reveal()}><FolderOpen aria-hidden="true" /> Ouvrir le dossier</button></div>
        </>
      ) : d.status === "rejected" ? (
        <strong>Livraison refusée : rien n'a été appliqué.</strong>
      ) : (
        <>
          <strong>Livraison prête : {d.lines} lignes pour le projet « {d.projectName} »</strong>
          <span style={{ fontSize: 13, opacity: 0.85 }}>
            {unverified ? "Aucun test n'a tourné sur ce travail." : "Tests exécutés et verts."}
            {d.councilVerdict ? ` Avis des IA relectrices : ${d.councilVerdict}.` : " Aucune relecture par une autre IA."}
            {" "}Rien n'est écrit dans le projet tant que vous n'appliquez pas.
          </span>
          {unverified && !d.canApplyUnverified ? (
            <span style={{ fontSize: 13 }}>
              Pour appliquer un travail sans tests, activez « Utiliser mes abonnements, sans cage Docker » dans Réglages, IA.
            </span>
          ) : blocked ? (
            <span style={{ fontSize: 13 }}>Les IA relectrices ont bloqué ce travail : il ne peut pas être appliqué d'ici.</span>
          ) : (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="v2-btn v2-btn--primary" disabled={busy} onClick={() => void apply()}>
                <Check aria-hidden="true" /> {busy ? "Application…" : unverified ? "Appliquer sans tests" : "Appliquer au projet"}
              </button>
              <button type="button" className="v2-btn" disabled={busy} onClick={() => void reject()}><X aria-hidden="true" /> Refuser</button>
            </div>
          )}
        </>
      )}
      {note && <span role="alert" style={{ fontSize: 13, color: "var(--danger)" }}>{note}</span>}
    </section>
  );
}
