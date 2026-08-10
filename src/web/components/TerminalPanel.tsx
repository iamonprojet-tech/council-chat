// PR-UX-V2 — Drawer Terminal bash intégré au cockpit.
//
// Pile :
//   - xterm.js (@xterm/xterm + @xterm/addon-fit + @xterm/addon-web-links)
//   - WebSocket /ws/terminal/:sessionId créée juste-à-temps quand la
//     première ouverture est demandée par l'utilisateur
//   - état "collapsed | open" persisté dans localStorage (boby.terminalOpen)
//
// Gating :
//   - GET /api/terminal/status → { enabled }. Si false, le composant
//     se rend en disabled, l'utilisateur peut quand même cliquer
//     "Activer" pour voir l'explication.
//
// Sandbox :
//   - Toutes les frames "input" sont validées côté serveur (garde-fou à état).
//     Si bloqué, le serveur renvoie une frame `{ type: "blocked" }` + un
//     message ANSI rouge dans le terminal.

import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";

const LS_OPEN_KEY = "boby.terminalOpen";

interface StatusResp {
  ok: boolean;
  enabled: boolean;
  /** Raison exacte du refus côté serveur (flag manquant, prod gate…). */
  reason?: string | null;
  dangerousAllowed?: boolean;
}

interface SessionResp {
  ok: boolean;
  sessionId?: string;
  startCwd?: string;
  error?: string;
}

function wsUrl(sessionId: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws/terminal/${encodeURIComponent(sessionId)}`;
}

export function TerminalPanel(): React.ReactElement {
  const [open, setOpen] = useState<boolean>(() => {
    try { return localStorage.getItem(LS_OPEN_KEY) === "1"; } catch { return false; }
  });
  const [status, setStatus] = useState<StatusResp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [dangerous, setDangerous] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const sessionIdRef = useRef<string | null>(null);

  // Persist open state.
  useEffect(() => {
    try { localStorage.setItem(LS_OPEN_KEY, open ? "1" : "0"); } catch { /* quota */ }
  }, [open]);

  // Le drawer est en `position: fixed` : ouvert, il recouvrait le composer
  // (audit UI 2026-08-10, P3 #18). On publie sa hauteur RÉELLE sur la racine
  // du document, et le CSS réserve exactement ça. Une valeur en dur (42vh, la
  // hauteur maximale) sur-réservait : replié comme déplié sur un contenu
  // court, le composer remontait de 190px pour un drawer de 66px.
  useEffect(() => {
    const el = rootRef.current;
    const root = document.documentElement;
    if (!el) return;
    const publish = (): void => {
      root.style.setProperty("--boby-terminal-h", `${Math.round(el.getBoundingClientRect().height)}px`);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--boby-terminal-h");
    };
  }, [open]);

  // Fetch status once (lazy : on n'interroge qu'à la première ouverture
  // pour ne pas charger /api/terminal/status si Bibi n'ouvre jamais le
  // drawer).
  useEffect(() => {
    if (!open || status !== null) return;
    void fetch("/api/terminal/status", { credentials: "same-origin" })
      .then((r) => r.json() as Promise<StatusResp>)
      .then((s) => {
        setStatus(s);
        setDangerous(Boolean(s.dangerousAllowed));
      })
      .catch((err) => {
        setStatus({ ok: false, enabled: false });
        setError(String(err));
      });
  }, [open, status]);

  // Mount xterm + connect WS quand drawer ouvert + enabled.
  useEffect(() => {
    if (!open) return;
    if (!status?.enabled) return;
    if (termRef.current) return; // déjà monté
    const host = containerRef.current;
    if (!host) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily:
        "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace",
      theme: {
        background: "#0b0b10",
        foreground: "#e6e6ec",
        cursor: "#74e1ff",
      },
      scrollback: 5000,
      convertEol: true,
    });
    const fit = new FitAddon();
    const links = new WebLinksAddon();
    term.loadAddon(fit);
    term.loadAddon(links);
    term.open(host);
    try { fit.fit(); } catch { /* host not laid out */ }
    termRef.current = term;
    fitRef.current = fit;

    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch("/api/terminal/sessions", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cols: term.cols, rows: term.rows }),
        });
        const json = (await res.json()) as SessionResp;
        if (!json.ok || !json.sessionId) {
          term.write(`\r\n\x1b[31mErreur création session : ${json.error ?? "?"}\x1b[0m\r\n`);
          return;
        }
        if (cancelled) return;
        sessionIdRef.current = json.sessionId;
        const ws = new WebSocket(wsUrl(json.sessionId));
        wsRef.current = ws;

        ws.onopen = () => {
          setConnected(true);
          term.write("\x1b[2m-- terminal boby connecté --\x1b[0m\r\n");
        };
        ws.onclose = () => {
          setConnected(false);
          term.write("\r\n\x1b[2m-- terminal fermé --\x1b[0m\r\n");
        };
        ws.onerror = () => {
          term.write("\r\n\x1b[31m-- erreur WebSocket --\x1b[0m\r\n");
        };
        ws.onmessage = (ev: MessageEvent) => {
          let frame: { type?: string; data?: string; pattern?: string; code?: number; message?: string };
          try {
            frame = JSON.parse(String(ev.data));
          } catch {
            return;
          }
          if (frame.type === "output" && typeof frame.data === "string") {
            term.write(frame.data);
          } else if (frame.type === "blocked") {
            // Le bandeau ANSI est déjà envoyé par le serveur via "output".
            // On note dans l'état React pour un éventuel toast.
            setError(`Commande bloquée: ${frame.pattern ?? "?"}`);
            setTimeout(() => setError(null), 4000);
          } else if (frame.type === "exit") {
            term.write(`\r\n\x1b[2m[exit code=${frame.code}]\x1b[0m\r\n`);
          } else if (frame.type === "error" && frame.message) {
            term.write(`\r\n\x1b[31m${frame.message}\x1b[0m\r\n`);
          }
        };

        // Keyboard input → WS
        term.onData((data: string) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "input", data }));
          }
        });
        // Resize → WS
        term.onResize(({ cols, rows }) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "resize", cols, rows }));
          }
        });
      } catch (err) {
        term.write(`\r\n\x1b[31mErreur : ${String(err)}\x1b[0m\r\n`);
      }
    })();

    // Resize observer
    const ro = new ResizeObserver(() => {
      try { fit.fit(); } catch { /* layout pas prêt */ }
    });
    ro.observe(host);

    return () => {
      cancelled = true;
      ro.disconnect();
      try { wsRef.current?.close(); } catch { /* ignore */ }
      wsRef.current = null;
      try { term.dispose(); } catch { /* ignore */ }
      termRef.current = null;
      fitRef.current = null;
      sessionIdRef.current = null;
      setConnected(false);
    };
  }, [open, status?.enabled]);

  return (
    <div ref={rootRef} className={`cc-terminal ${open ? "cc-terminal--open" : "cc-terminal--collapsed"}`}>
      <button
        type="button"
        className="cc-terminal__toggle"
        onClick={() => setOpen((v) => !v)}
        title={open ? "Fermer le terminal" : "Ouvrir le terminal"}
      >
        <span className="cc-terminal__toggle-icon">▶</span>
        <span className="cc-terminal__toggle-label">Terminal</span>
        {connected && open && (
          <span className="cc-terminal__dot cc-terminal__dot--ok" title="connecté" />
        )}
        {dangerous && open && (
          <span className="cc-terminal__badge cc-terminal__badge--danger" title="Sandbox désactivée">
            DANGER
          </span>
        )}
      </button>
      {open && (
        <div className="cc-terminal__body">
          {status === null && (
            <div className="cc-terminal__placeholder">Vérification du statut…</div>
          )}
          {status && !status.enabled && (
            <div className="cc-terminal__placeholder">
              Terminal désactivé côté serveur
              {status.reason ? (
                <>
                  {" "}(<code>{status.reason}</code>)
                </>
              ) : null}
              .
              {/* Le motif brut est exact mais muet sur l'intention : sans cette
                  phrase, un verrouillage DÉLIBÉRÉ se lit comme une panne ou une
                  variable oubliée. Aucune alternative n'est proposée — il n'en
                  existe pas côté hôte. */}
              {status.reason?.includes("in production") ? (
                <div style={{ marginTop: 8, opacity: 0.85 }}>
                  Verrouillage volontaire : un shell hôte depuis le navigateur sur
                  une instance exposée sur Internet n'est pas activable
                  d'un clic. Le déverrouiller demande un accès à la machine.
                </div>
              ) : null}
            </div>
          )}
          {status?.enabled && (
            <div ref={containerRef} className="cc-terminal__xterm" />
          )}
          {error && (
            <div className="cc-terminal__error">{error}</div>
          )}
        </div>
      )}
    </div>
  );
}
