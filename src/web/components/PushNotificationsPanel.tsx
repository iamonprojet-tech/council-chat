// Panneau "Notifications mobile" intégrable dans SettingsPanel.
// Affiche l'état de la subscription Web Push et le bouton
// activer/désactiver. Marche sur Android Chrome/Firefox et iOS Safari
// 16.4+ (PWA installée écran d'accueil).
//
// PR #21, mai 2026 — frontend de PR #18 backend.

import { useEffect, useId, useState } from "react";
import { Trash2 } from "lucide-react";

interface PushSubscriptionInfo {
  id: string;
  label: string | null;
  user_agent: string;
  created_at: string;
  last_used_at: string | null;
}

interface State {
  status: "loading" | "unsupported" | "denied" | "off" | "on" | "error";
  error: string | null;
  /** Souscription en cours — le bouton doit le dire (audit P0 #8). */
  busy?: boolean;
  myDeviceLabel: string;
  subscriptions: PushSubscriptionInfo[];
}

const DEFAULT_LABEL =
  typeof navigator !== "undefined"
    ? `${/iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : /Mac/.test(navigator.userAgent) ? "Mac" : /Android/.test(navigator.userAgent) ? "Android" : "Appareil"} Bibi`
    : "Appareil";

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  // Allocate sur un ArrayBuffer "strict" (pas SharedArrayBuffer) pour
  // que pushManager.subscribe.applicationServerKey accepte le type.
  const buf = new ArrayBuffer(raw.length);
  const arr = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

function bufToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

/** Borne une promesse qui peut ne jamais se résoudre (serviceWorker.ready). */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(message)), ms)),
  ]);
}

async function jget<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "include" });
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json();
}

async function jpost<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json();
}

async function jdelete<T>(url: string): Promise<T> {
  const r = await fetch(url, { method: "DELETE", credentials: "include" });
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json();
}

export function PushNotificationsPanel(): React.ReactElement {
  const deviceLabelId = useId();
  const [state, setState] = useState<State>({
    status: "loading",
    error: null,
    myDeviceLabel: DEFAULT_LABEL,
    subscriptions: [],
  });
  // Spec 003 — interrupteur des notifications métier (approbations, confirmations, fins de run).
  const [triggersEnabled, setTriggersEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/push/triggers", { credentials: "include" })
      .then((r) => r.json() as Promise<{ enabled?: boolean }>)
      .then((j) => setTriggersEnabled(j.enabled ?? null))
      .catch(() => setTriggersEnabled(null));
  }, []);
  async function toggleTriggers(enabled: boolean): Promise<void> {
    try {
      const j = (await jpost<{ enabled: boolean }>("/api/push/triggers", { enabled }));
      setTriggersEnabled(j.enabled);
    } catch (err) {
      setState((s) => ({ ...s, status: "error", error: err instanceof Error ? err.message : String(err) }));
    }
  }

  async function refreshState(): Promise<void> {
    // 1. Support browser
    if (
      typeof window === "undefined" ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window)
    ) {
      setState((s) => ({ ...s, status: "unsupported", error: null }));
      return;
    }
    // 2. Permission OS
    if (Notification.permission === "denied") {
      setState((s) => ({ ...s, status: "denied", error: null }));
      return;
    }
    // 3. État subscription locale
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      const list = await jget<{ subscriptions: PushSubscriptionInfo[] }>(
        "/api/push/subscriptions",
      );
      setState((s) => ({
        ...s,
        status: sub ? "on" : "off",
        subscriptions: list.subscriptions,
        error: null,
      }));
    } catch (err) {
      setState((s) => ({
        ...s,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  useEffect(() => {
    void refreshState();
  }, []);

  async function subscribe(): Promise<void> {
    setState((s) => ({ ...s, error: null, busy: true }));
    try {
      const perm = await Notification.requestPermission();
      // « default » ≠ « denied ». Chrome supprime la boîte de dialogue quand
      // l'engagement du site est faible ou qu'un prompt a déjà été ignoré :
      // requestPermission() rend alors « default » SANS rien afficher. Le code
      // basculait en "denied", donc aucun prompt, aucun POST, et un état muet
      // — exactement le bouton « totalement mort » du rapport
      // (audit ticket unique 2026-08-10, P0 #8).
      if (perm === "default") {
        setState((s) => ({
          ...s,
          status: "off",
          busy: false,
          error:
            "Le navigateur n'a pas affiché la demande d'autorisation. Ouvre l'icône " +
            "de cadenas (ou la cloche) dans la barre d'adresse et autorise les " +
            "notifications pour ce site, puis réessaie.",
        }));
        return;
      }
      if (perm !== "granted") {
        setState((s) => ({ ...s, status: "denied", busy: false, error: null }));
        return;
      }
      // `serviceWorker.ready` ne se résout JAMAIS s'il n'y a pas de
      // registration active pour ce scope : sans borne, le bouton reste
      // silencieux indéfiniment.
      const reg = await withTimeout(
        navigator.serviceWorker.ready,
        10_000,
        "Le service worker n'est pas actif sur cette page (recharge la page, ou installe la PWA sur iOS).",
      );
      const { publicKey } = await jget<{ publicKey: string }>("/api/push/public-key");
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      });
      await jpost("/api/push/subscribe", {
        endpoint: sub.endpoint,
        p256dh: bufToBase64(sub.getKey("p256dh")!),
        auth: bufToBase64(sub.getKey("auth")!),
        user_agent: navigator.userAgent,
        label: state.myDeviceLabel,
      });
      await refreshState();
      setState((s) => ({ ...s, busy: false }));
    } catch (err) {
      setState((s) => ({
        ...s,
        status: "error",
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  async function unsubscribe(localOnly: boolean, remoteId?: string): Promise<void> {
    try {
      if (!localOnly) {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await sub.unsubscribe();
        }
      }
      if (remoteId) {
        await jdelete(`/api/push/subscriptions/${encodeURIComponent(remoteId)}`);
      }
      await refreshState();
    } catch (err) {
      setState((s) => ({
        ...s,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  async function sendTest(): Promise<void> {
    try {
      await jpost("/api/push/test", {});
    } catch (err) {
      setState((s) => ({
        ...s,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  return (
    <div className="push-panel">
      <div className="section-title">Notifications mobile</div>

      {state.status === "unsupported" && (
        <div className="note note--warn">
          Ce navigateur ne supporte pas Web Push. iOS &lt; 16.4 ou navigateur ancien.
          Sur iPhone, ajoute boby à l'écran d'accueil et ouvre depuis l'icône.
        </div>
      )}

      {state.status === "denied" && (
        <div className="note note--warn">
          Les notifications de boby sont refusées sur cet appareil. Pour les réactiver, ouvrez
          les réglages de notifications de votre système (sur Mac : Réglages Système → Notifications → boby).
        </div>
      )}

      {state.status === "loading" && <div className="note">Vérification…</div>}

      {state.status === "error" && (
        <div className="note note--warn">Erreur : {state.error}</div>
      )}

      {(state.status === "off" || state.status === "on") && (
        <>
          <div className="field">
            <label htmlFor={deviceLabelId}>Étiquette de cet appareil</label>
            <input
              id={deviceLabelId}
              value={state.myDeviceLabel}
              onChange={(e) =>
                setState((s) => ({ ...s, myDeviceLabel: e.target.value }))
              }
              placeholder="iPhone Bibi"
              maxLength={64}
            />
          </div>
          {state.status === "off" ? (
            <>
              {state.error && (
                <div className="note note--warn" role="alert" style={{ marginBottom: 8 }}>
                  {state.error}
                </div>
              )}
              <button
                className="btn btn--primary"
                disabled={state.busy === true}
                onClick={() => void subscribe()}
              >
                {state.busy ? "Activation…" : "Activer les notifications sur cet appareil"}
              </button>
            </>
          ) : (
            <div className="row-actions">
              <button className="btn" onClick={() => void unsubscribe(false)}>
                Désactiver sur cet appareil
              </button>
              <button className="btn" onClick={() => void sendTest()}>
                Envoyer une notif test
              </button>
            </div>
          )}
        </>
      )}

      {state.subscriptions.length > 0 && (
        <>
          <div className="section-title" style={{ marginTop: 16 }}>
            Appareils enregistrés ({state.subscriptions.length})
          </div>
          <ul className="push-list">
            {state.subscriptions.map((s) => (
              <li key={s.id} className="push-list__item">
                <div>
                  <strong>{s.label ?? "(sans label)"}</strong>
                  <div className="push-list__ua">{s.user_agent.slice(0, 80)}</div>
                  <div className="push-list__meta">
                    enregistré {new Date(s.created_at).toLocaleString("fr-FR")}
                    {s.last_used_at && (
                      <> — utilisé {new Date(s.last_used_at).toLocaleString("fr-FR")}</>
                    )}
                  </div>
                </div>
                {/* Action destructive : icône + libellé, et le style qui va
                    avec (audit ticket unique 2026-08-10, P3 #47). */}
                <button
                  className="btn btn--sm btn--danger-ghost"
                  onClick={() => void unsubscribe(true, s.id)}
                  title="Supprimer cet appareil de la liste"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                >
                  <Trash2 size={14} aria-hidden="true" /> Supprimer
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {triggersEnabled !== null && (
        <label className="field" style={{ marginTop: 16, display: "flex", gap: 8, alignItems: "center" }}>
          {/* `.field input` étire tout champ sur la largeur : une case à cocher se retrouvait loin de son libellé. */}
          <input
            type="checkbox"
            style={{ width: "auto", flex: "none" }}
            checked={triggersEnabled}
            onChange={(e) => void toggleTriggers(e.target.checked)}
          />
          Me prévenir des demandes d’accord et des fins de tâche
        </label>
      )}
    </div>
  );
}
