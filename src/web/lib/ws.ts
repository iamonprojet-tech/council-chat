// Client WebSocket : reconnexion automatique. Pas de file d'attente : une commande émise
// pendant une coupure n'est pas gardée pour partir seule plus tard (l'utilisateur ne le
// verrait pas) ; `send` dit si elle est partie, et l'appelant prévient l'utilisateur.
import type { ServerEvent } from "./types.ts";
import { notifySessionLost } from "./session_lost.ts";

export interface WsClient {
  /** Vrai si la commande est partie ; faux si la connexion est coupée (rien n'est gardé). */
  send: (cmd: unknown) => boolean;
  close: () => void;
}

const listeners = new Set<(e: ServerEvent) => void>();
const reconnects = new Set<() => void>();

/** Écoute en plus les événements du serveur (le bureau) ; renvoie le désabonnement. */
export function onServerEvent(fn: (e: ServerEvent) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Prévenu quand la socket se rouvre après une coupure (événements perdus entre-temps). */
export function onServerReconnect(fn: () => void): () => void {
  reconnects.add(fn);
  return () => {
    reconnects.delete(fn);
  };
}

export function connectWs(
  onEvent: (e: ServerEvent) => void,
  onStatus?: (connected: boolean) => void,
  /**
   * Appelé quand la socket se rouvre APRÈS une coupure (jamais à la première
   * connexion). Les événements émis pendant la coupure sont définitivement
   * perdus : l'appelant doit recharger l'état depuis l'API, sinon la vue reste
   * figée jusqu'à un rechargement manuel — c'est ce qui faisait croire que le
   * mode débat ne streamait pas (audit ticket unique 2026-08-10, P0 #4).
   */
  onReconnect?: () => void,
): WsClient {
  let ws: WebSocket | null = null;
  let closed = false;
  let everConnected = false;

  const open = (): void => {
    // Sélection du schéma selon HTTPS/HTTP courant — supporte une UI servie
    // sous TLS (Tailscale MagicDNS cert, reverse-proxy, etc.).
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${scheme}://${location.host}/ws`);
    ws.onopen = () => {
      onStatus?.(true);
      if (everConnected) {
        onReconnect?.();
        reconnects.forEach((fn) => fn());
      }
      everConnected = true;
    };
    ws.onmessage = (ev: MessageEvent) => {
      try {
        const e = JSON.parse(String(ev.data)) as ServerEvent;
        onEvent(e);
        listeners.forEach((fn) => fn(e));
      } catch {
        /* trame illisible : ignorée */
      }
    };
    ws.onclose = (ev: CloseEvent) => {
      onStatus?.(false);
      // 1008 : le serveur refuse (session expirée ou révoquée) ; rouvrir en boucle ne servirait à rien.
      if (ev.code === 1008 && !closed) {
        closed = true;
        notifySessionLost();
      }
      if (!closed) setTimeout(open, 1500);
    };
    ws.onerror = () => ws?.close();
  };
  open();

  return {
    send: (cmd: unknown) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(cmd));
      return true;
    },
    close: () => {
      closed = true;
      ws?.close();
    },
  };
}
