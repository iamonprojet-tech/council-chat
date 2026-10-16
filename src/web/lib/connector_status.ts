// État d'une IA dit en clair : « répond », « ne répond pas : … », « non connectée »,
// avec l'action à faire. Remplace les étiquettes techniques (inference_tested, failed…).
import type { ConnectorInfo } from "./types.ts";

export type StatusTone = "ok" | "idle" | "bad" | "off";

export interface ConnectorStatus {
  tone: StatusTone;
  /** Court : « Répond », « Ne répond pas », « Non connectée »… */
  label: string;
  /** Ce qu'il faut savoir ou faire, une phrase. */
  hint: string | null;
  /** Reconnexion nécessaire (le bouton « Tester » reste proposé dans tous les cas). */
  needsLogin: boolean;
}

const heure = (iso?: string): string | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : null;
};

export function connectorStatus(c: ConnectorInfo): ConnectorStatus {
  const h = c.health;
  if (!c.enabled) return { tone: "off", label: "Désactivée", hint: "Activez-la pour l'utiliser.", needsLogin: false };
  if (!h) return { tone: "idle", label: "Pas encore vérifiée", hint: "Cliquez sur « Tester » pour vérifier qu'elle répond.", needsLogin: false };
  if (h.needsLogin === true || h.authenticated === false) {
    return {
      tone: "bad", label: "Non connectée", needsLogin: true,
      hint: h.reason ?? "Reconnectez ce compte, puis cliquez sur « Tester ».",
    };
  }
  if (h.failed === true) {
    return {
      tone: "bad", needsLogin: false,
      label: h.inference_tested ? "Ne répond pas" : "Indisponible",
      hint: h.reason ?? h.detail,
    };
  }
  if (h.ok === true && h.inference_tested === true) {
    const at = heure(h.tested_at);
    return { tone: "ok", label: "Répond", hint: at ? `Vérifiée à ${at}.` : null, needsLogin: false };
  }
  if (h.available === true) {
    return { tone: "idle", label: "Pas encore vérifiée", hint: "Installée, mais aucune réponse n'a encore été testée. Cliquez sur « Tester ».", needsLogin: false };
  }
  return { tone: "bad", label: "Indisponible", hint: h.reason ?? h.detail, needsLogin: false };
}
