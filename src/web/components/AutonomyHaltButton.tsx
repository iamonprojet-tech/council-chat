// Arrêt d'urgence du cockpit : pose ou lève le kill switch global d'autonomie
// (POST /api/autonomy/halt), toujours après confirmation explicite.
//
// Le dialogue est rendu par portail dans la racine du cockpit : le header a un
// backdrop-filter qui piégerait sa superposition fixe sous le contenu, et la
// racine `.bclaude` porte les variables du thème.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OctagonX } from "lucide-react";
import { AppDialog } from "./AppDialog.tsx";
import { api } from "../lib/api.ts";

export function AutonomyHaltButton(): React.ReactElement {
  const [halted, setHalted] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // L'état peut changer ailleurs (Telegram, autre onglet) : relu au montage,
  // toutes les 30 s et juste avant d'ouvrir la confirmation.
  const refresh = (): Promise<void> => api.autonomyStatus().then(
    (r) => { if (typeof r.halted === "boolean") setHalted(r.halted); },
    () => undefined,
  );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    return () => clearInterval(timer);
  }, []);

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.setAutonomyHalt(halted !== true);
      if (typeof r.halted !== "boolean") throw new Error(r.error ?? "réponse serveur invalide");
      setHalted(r.halted);
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const label = halted ? "Autonomie suspendue — lever l'arrêt d'urgence" : "Arrêt d'urgence de l'autonomie";
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`bclaude__icon-btn bclaude__halt-btn${halted ? " bclaude__halt-btn--on" : ""}`}
        onClick={() => { setError(null); void refresh().then(() => setConfirming(true)); }}
        title={label}
        aria-label={label}
        aria-pressed={halted === true}
      >
        <OctagonX size={17} />
      </button>
      {confirming && createPortal(<AppDialog
        open={confirming}
        title={halted ? "Lever l'arrêt d'urgence ?" : "Arrêt d'urgence ?"}
        description={halted
          ? "L'autonomie de boby (daemon, boucle agentique, moteur, routines) pourra de nouveau démarrer des runs."
          : "Toute l'autonomie de boby est suspendue : aucun nouveau run ne démarre et les runs en cours s'arrêtent à leur prochaine étape."}
        confirmLabel={halted ? "Lever l'arrêt" : "Tout arrêter"}
        danger={!halted}
        busy={busy}
        onConfirm={() => { void confirm(); }}
        onCancel={() => setConfirming(false)}
      >
        {error && <p role="alert">Échec : {error}</p>}
      </AppDialog>, buttonRef.current?.closest(".bclaude") ?? document.body)}
    </>
  );
}
