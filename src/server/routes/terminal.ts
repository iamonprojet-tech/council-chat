// PR-UX-V2 — Routes Terminal intégré (REST + WebSocket).
//
//   POST   /api/terminal/sessions          — crée une session (renvoie id)
//   GET    /api/terminal/status            — flags d'activation
//   GET    /ws/terminal/:sessionId         — bridge stdio bash ↔ navigateur
//
// Gating : BOBY_TERMINAL_ENABLED=1. Si off, la session REST et le WS ne sont
// pas enregistrés — mais `/api/terminal/status` l'est TOUJOURS, sinon l'UI
// reçoit un 404 opaque et affiche « active BOBY_TERMINAL_ENABLED=1 » alors que
// la vraie cause peut être tout autre (audit UI 2026-08-10, P0 #4).
//
// Auth : `/api/terminal/*` est protégé par le hook global onRequest. Pour
// le WS, on duplique le check (cookie session + origin) comme `/ws`.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { WebSocket } from "ws";

import {
  isTerminalEnabled,
  terminalDisabledReason,
  createTerminalSession,
  getTerminalSession,
  closeTerminalSession,
  createSandboxInputGuard,
} from "../services/terminal_pty.ts";
import { auditSid, insertAuditEvent, isAuthSessionActive } from "../db.ts";

// Doit matcher SESSION_COOKIE de src/server/app.ts.
const SESSION_COOKIE = "hermes_session";

// Frame format navigateur → serveur :
//   { type: "input",  data: "ls\r" }
//   { type: "resize", cols: 120, rows: 40 }
//   { type: "ping" }
// Frame format serveur → navigateur :
//   { type: "output", data: "..." }
//   { type: "exit", code: number, signal: string | null }
//   { type: "blocked", pattern: "rm -rf /" }
//   { type: "error", message: "..." }

interface TerminalRouteDeps {
  isAuthed: (req: FastifyRequest) => boolean;
  originAllowed: (origin: string | undefined) => boolean;
  /**
   * Enregistre la socket auprès du registre de app.ts pour qu'une révocation de
   * session la ferme. Sans ça, /ws/terminal — dont la session n'est vérifiée
   * qu'à l'upgrade — survivrait à la révocation comme /ws le faisait.
   */
  trackAuthedSocket: (socket: WebSocket, sid: string) => void;
}

export function registerTerminalRoutes(
  app: FastifyInstance,
  deps: TerminalRouteDeps,
): void {
  // -------------------------------------------------------------------------
  // GET /api/terminal/status — TOUJOURS enregistrée (activée ou non).
  // -------------------------------------------------------------------------
  app.get("/api/terminal/status", async () => {
    const reason = terminalDisabledReason();
    return {
      ok: true,
      enabled: reason === null,
      reason,
      dangerousAllowed:
        reason === null && process.env.BOBY_TERMINAL_ALLOW_DANGEROUS === "1",
    };
  });

  if (!isTerminalEnabled()) {
    app.log.info({
      msg: "[terminal] terminal session routes NOT registered",
      reason: terminalDisabledReason(),
    });
    // BOBY-AUDIT-0013 : sans cette route de repli, une connexion à
    // /ws/terminal/:id ne rencontrait AUCUN handler et le client subissait une
    // fermeture sans code (1005, motif vide), là où /ws et /ws/classroom
    // répondent 1008 avec un motif. Une fonctionnalité DÉSACTIVÉE doit se
    // déclarer comme telle, pas ressembler à une panne inexpliquée.
    //
    // L'ordre origine → session → motif est délibéré : un anonyme n'apprend
    // pas l'état du drapeau d'activation, exactement comme sur les autres WS.
    app.get("/ws/terminal/:sessionId", { websocket: true }, (
      socket: WebSocket,
      req: FastifyRequest,
    ) => {
      if (!deps.originAllowed(req.headers.origin)) {
        socket.close(1008, "origin non autorisée");
        return;
      }
      if (!deps.isAuthed(req)) {
        socket.close(1008, "non authentifié");
        return;
      }
      socket.close(1008, "terminal désactivé");
    });
    return;
  }
  app.log.warn({ msg: "[terminal] BOBY_TERMINAL_ENABLED=1 — /api/terminal/* + /ws/terminal/:id ENABLED" });

  // -------------------------------------------------------------------------
  // POST /api/terminal/sessions
  // -------------------------------------------------------------------------
  app.post("/api/terminal/sessions", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { cwd?: string; cols?: number; rows?: number };
    // Cet `actor` part dans audit_events (terminal_pty.ts) : jamais le cookie brut.
    const actor = auditSid(req.cookies?.[SESSION_COOKIE] ?? "user");
    try {
      const sess = createTerminalSession({
        cwd: body.cwd,
        cols: body.cols,
        rows: body.rows,
        actor,
      });
      return reply.code(201).send({
        ok: true,
        sessionId: sess.id,
        startCwd: sess.startCwd,
      });
    } catch (err) {
      return reply.code(500).send({ ok: false, error: String(err) });
    }
  });

  // -------------------------------------------------------------------------
  // GET /ws/terminal/:sessionId
  // -------------------------------------------------------------------------
  app.get("/ws/terminal/:sessionId", { websocket: true }, (
    socket: WebSocket,
    req: FastifyRequest,
  ) => {
    if (!deps.originAllowed(req.headers.origin)) {
      socket.close(1008, "origin non autorisée");
      return;
    }
    if (!deps.isAuthed(req)) {
      socket.close(1008, "non authentifié");
      return;
    }

    const params = req.params as { sessionId?: string };
    const sessionId = params.sessionId ?? "";
    const sess = getTerminalSession(sessionId);
    if (!sess) {
      socket.close(1008, "session inconnue");
      return;
    }

    // Le registre reçoit le sid RÉEL (c'est à lui que la révocation compare),
    // l'audit reçoit l'empreinte : confondre les deux est silencieux.
    const sid = req.cookies?.[SESSION_COOKIE] ?? "";
    if (sid) deps.trackAuthedSocket(socket, sid);
    const actor = auditSid(sid || "user");
    let closed = false;
    const inputGuard = createSandboxInputGuard();

    const send = (frame: Record<string, unknown>): void => {
      if (closed) return;
      try {
        socket.send(JSON.stringify(frame));
      } catch {
        /* socket fermé */
      }
    };

    // PTY → WebSocket
    const onData = sess.pty.onData((data: string) => {
      send({ type: "output", data });
    });
    const onExit = sess.pty.onExit(({ exitCode, signal }) => {
      send({ type: "exit", code: exitCode, signal: signal ?? null });
      try {
        socket.close(1000, "pty exited");
      } catch {
        /* ignore */
      }
    });

    // WebSocket → PTY
    socket.on("message", (raw: Buffer) => {
      // Session révoquée depuis un autre processus (rotate-token) : aucune entrée n'atteint le shell.
      if (sid && !isAuthSessionActive(sid)) {
        try { socket.close(1008, "session expirée"); } catch { /* déjà morte */ }
        return;
      }
      let frame: { type?: string; data?: string; cols?: number; rows?: number };
      try {
        frame = JSON.parse(raw.toString()) as typeof frame;
      } catch {
        send({ type: "error", message: "trame JSON invalide" });
        return;
      }
      if (frame.type === "input" && typeof frame.data === "string") {
        const verdict = inputGuard.check(frame.data);
        if (!verdict.ok) {
          insertAuditEvent("terminal.command.blocked", actor, {
            sessionId,
            pattern: verdict.pattern,
            preview: inputGuard.pending().slice(0, 200) || frame.data.slice(0, 200),
          });
          send({ type: "blocked", pattern: verdict.pattern });
          // Envoie un newline + bannière à l'utilisateur pour signaler
          // visuellement le blocage. Sans toucher au shell réel.
          send({
            type: "output",
            data: `\r\n\x1b[31m⛔ Commande bloquée par la sandbox (pattern: ${verdict.pattern}). Set BOBY_TERMINAL_ALLOW_DANGEROUS=1 pour autoriser.\x1b[0m\r\n`,
          });
          return;
        }
        sess.pty.write(frame.data);
      } else if (frame.type === "resize") {
        const cols = Math.max(20, Math.min(Number(frame.cols) || 80, 400));
        const rows = Math.max(8, Math.min(Number(frame.rows) || 24, 200));
        try {
          sess.pty.resize(cols, rows);
        } catch {
          /* ignore */
        }
      } else if (frame.type === "ping") {
        send({ type: "pong" });
      }
    });

    socket.on("close", () => {
      closed = true;
      try { onData.dispose(); } catch { /* ignore */ }
      try { onExit.dispose(); } catch { /* ignore */ }
      closeTerminalSession(sessionId, actor, "ws-close");
    });
  });
}
