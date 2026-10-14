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

interface AutonomyHaltButtonProps {
  /** Interface v2 : la barre d'état suit aussitôt l'état confirmé par le serveur. */
  onChange?: (halted: boolean) => void;
}

export function AutonomyHaltButton({ onChange }: AutonomyHaltButtonProps): React.ReactElement {
  const [halted, setHalted] = useState<boolean | null>(null);
  // Action figée à l'ouverture du dialogue (true = arrêter, false = lever) :
  // le polling peut changer `halted`, jamais le sens de ce qui est confirmé.
  const [target, setTarget] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // L'état peut changer ailleurs (Telegram, autre onglet) : relu au montage,
  // toutes les 30 s et juste avant d'ouvrir la confirmation.
  const refresh = (): Promise<boolean | null> => api.autonomyStatus().then(
    (r) => {
      if (typeof r.halted !== "boolean") return null;
      setHalted(r.halted);
      return r.halted;
    },
    () => null,
  );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    return () => clearInterval(timer);
  }, []);

  const confirm = async (halt: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.setAutonomyHalt(halt);
      if (typeof r.halted !== "boolean") {
        throw new Error(`${r.error ?? "réponse serveur invalide"} — ${halt ? "arrêt" : "levée"} non confirmé${halt ? "" : "e"}`);
      }
      setHalted(r.halted);
      if (onChange) onChange(r.halted);
      setTarget(null);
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
        onClick={() => {
          setError(null);
          void refresh().then((fresh) => setTarget(fresh !== true));
        }}
        title={label}
        aria-label={label}
        aria-pressed={halted === true}
      >
        <OctagonX size={17} />
      </button>
      {target !== null && createPortal(<AppDialog
        open
        title={target ? "Arrêt d'urgence ?" : "Lever l'arrêt d'urgence ?"}
        description={target
          ? "Toute l'autonomie de boby est suspendue : aucun nouveau run ne démarre et les runs en cours s'arrêtent à leur prochaine étape."
          : "L'autonomie de boby (daemon, boucle agentique, moteur, routines) pourra de nouveau démarrer des runs."}
        confirmLabel={target ? "Tout arrêter" : "Lever l'arrêt"}
        danger={target}
        busy={busy}
        onConfirm={() => { void confirm(target); }}
        onCancel={() => setTarget(null)}
      >
        {error && <p role="alert">Échec : {error}</p>}
      </AppDialog>, buttonRef.current?.closest(".bclaude") ?? document.body)}
    </>
  );
}
