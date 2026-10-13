// Spec 006 — réglages des questions à l'humain : exposition de l'outil aux
// agents (`ask_human.enabled`) et relance automatique du tour à la réponse
// (`ask_human.auto_resume`). Les deux sont OFF par défaut côté serveur.

import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { errorMessage } from "../lib/api_error.ts";

interface AskHumanState {
  enabled: boolean;
  auto_resume: boolean;
}

export function AskHumanSettings(): React.ReactElement {
  const [state, setState] = useState<AskHumanState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.questions.settings()
      .then((r) => { if (r.ok) setState({ enabled: r.enabled, auto_resume: r.auto_resume }); else setError(r.error); })
      .catch((err) => setError(errorMessage(err)));
  }, []);

  async function patch(change: Partial<AskHumanState>): Promise<void> {
    try {
      const r = await api.questions.setSettings(change);
      if (!r.ok) { setError(r.error); return; }
      setError(null);
      setState({ enabled: r.enabled, auto_resume: r.auto_resume });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="ask-human-settings">
      <div className="note">
        Une IA peut te poser une question au lieu de deviner : le téléphone vibre, tu réponds
        depuis Telegram ou ici, la réponse revient dans la conversation.
      </div>
      {error && <div className="wf-banner__err" role="alert">{error}</div>}
      {state && (
        <>
          <label className="field" style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={state.enabled}
              onChange={(e) => void patch({ enabled: e.target.checked })}
            />
            Autoriser les IA à poser des questions (outil ask_human)
          </label>
          <label className="field" style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={state.auto_resume}
              onChange={(e) => void patch({ auto_resume: e.target.checked })}
            />
            Relancer automatiquement le tour quand je réponds (sinon le message est seulement posé)
          </label>
        </>
      )}
    </div>
  );
}
