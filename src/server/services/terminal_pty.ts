// PR-UX-V2 — Service Terminal PTY.
//
// Backend du Terminal intégré au cockpit boby :
//   - spawn /bin/bash sous node-pty
//   - bridge bidirectionnel WebSocket ↔ pty
//   - sandbox de patterns dangereux (rm -rf /, sudo, mkfs, dd /dev/, etc.)
//     contournable via BOBY_TERMINAL_ALLOW_DANGEROUS=1
//   - audit append-only de l'ouverture/fermeture des sessions
//
// Bibi est seul utilisateur (boby est un cockpit personnel) : la sandbox
// vise à empêcher un slip de doigt destructeur ou une commande émise par
// erreur via copy/paste, pas un attaquant souverain.
//
// Activation : BOBY_TERMINAL_ENABLED=1 (off par défaut). Si off, la route
// WS n'est pas enregistrée.

import { spawn as ptySpawn, type IPty } from "node-pty";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { insertAuditEvent } from "../db.ts";
import { scrubbedEnv } from "../safety/env_scrub.ts";
import { log } from "../logger.ts";

const ENV_FLAG = "BOBY_TERMINAL_ENABLED";
const DANGEROUS_FLAG = "BOBY_TERMINAL_ALLOW_DANGEROUS";

export function isTerminalEnabled(): boolean {
  return process.env[ENV_FLAG] === "1";
}

function dangerousAllowed(): boolean {
  return process.env[DANGEROUS_FLAG] === "1";
}

// Patterns dangereux. Volontairement large : la sandbox doit gêner, pas
// faire mine de protéger. Tout pattern matché renvoie une erreur claire à
// l'UI sans atteindre le pty.
const DANGEROUS_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*|--recursive)\s+(-[a-zA-Z]*f[a-zA-Z]*|--force)?\s*\/(?:\s|$)/, label: "rm -rf /" },
  { re: /\brm\s+-rf?\s+\/$/, label: "rm -rf /" },
  { re: /\bsudo\b/, label: "sudo" },
  { re: /\bsu\s+-?\b/, label: "su" },
  { re: /\bmkfs(\.[a-z0-9]+)?\b/, label: "mkfs" },
  { re: /\bdd\s+[^\n]*\bof=\/dev\//, label: "dd of=/dev/*" },
  { re: /\bdd\s+[^\n]*\bif=\/dev\/zero\b.*\bof=\//, label: "dd if=/dev/zero" },
  { re: /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/, label: "fork bomb" },
  { re: /\bshutdown\b/, label: "shutdown" },
  { re: /\breboot\b/, label: "reboot" },
  { re: /\bhalt\b/, label: "halt" },
  { re: /\bchmod\s+(-R\s+)?[0-7]*[0-7]?7\s+\/(?:\s|$)/, label: "chmod world-write /" },
  { re: /\bchown\s+(-R\s+)?[^\s]+\s+\/(?:\s|$)/, label: "chown /" },
  { re: />\s*\/dev\/sd[a-z]/, label: "redir > /dev/sd*" },
  { re: />\s*\/dev\/nvme/, label: "redir > /dev/nvme*" },
];

export interface SandboxResult {
  ok: boolean;
  pattern?: string;
}

/**
 * Inspecte un buffer (input clavier ou paste) avant de le pousser au pty.
 * Si dangerousAllowed() === true, passthrough. Sinon, le premier pattern
 * matché bloque l'envoi.
 *
 * Note : on inspecte aussi le carriage return — tant que la commande n'est
 * pas validée (\r ou \n), l'utilisateur peut encore corriger.
 */
export function checkSandbox(data: string): SandboxResult {
  if (dangerousAllowed()) return { ok: true };
  // Seulement valider sur enter — sinon on bloquerait le typing.
  if (!/[\r\n]/.test(data)) return { ok: true };
  for (const { re, label } of DANGEROUS_PATTERNS) {
    if (re.test(data)) return { ok: false, pattern: label };
  }
  return { ok: true };
}

export interface TerminalSession {
  id: string;
  pty: IPty;
  createdAt: number;
  startCwd: string;
}

const sessions = new Map<string, TerminalSession>();

export function createTerminalSession(opts: {
  cwd?: string;
  cols?: number;
  rows?: number;
  actor: string;
}): TerminalSession {
  const id = randomUUID();
  const cwd = opts.cwd && opts.cwd.length > 0 ? opts.cwd : process.env.HOME || process.cwd();
  const cols = Math.max(20, Math.min(opts.cols ?? 100, 400));
  const rows = Math.max(8, Math.min(opts.rows ?? 30, 200));

  // PS1 minimaliste pour ne pas dépendre du bashrc de l'utilisateur.
  // scrubbedEnv() retire les creds adapter injectées dynamiquement
  // (E2B_API_KEY, HIGGSFIELD_API_KEY, ...) pour ne pas les fuiter dans
  // le terminal interactif. Audit Codex v0.97.2.
  const env: NodeJS.ProcessEnv = scrubbedEnv({
    TERM: "xterm-256color",
    BOBY_TERMINAL: "1",
    PS1: "\\[\\e[36m\\]boby\\[\\e[0m\\]:\\w$ ",
  });

  const pty = ptySpawn("/bin/bash", ["--login"], {
    name: "xterm-256color",
    cols,
    rows,
    cwd,
    env: env as { [key: string]: string },
  });

  const sess: TerminalSession = {
    id,
    pty,
    createdAt: Date.now(),
    startCwd: cwd,
  };
  sessions.set(id, sess);

  insertAuditEvent("terminal.session.open", opts.actor, {
    sessionId: id,
    cwd,
    cols,
    rows,
    pid: pty.pid,
    host: hostname(),
    dangerousAllowed: dangerousAllowed(),
  });
  log("terminal", { msg: "session opened", id, pid: pty.pid, cwd });

  return sess;
}

export function getTerminalSession(id: string): TerminalSession | null {
  return sessions.get(id) ?? null;
}

export function closeTerminalSession(id: string, actor: string, reason: string): void {
  const sess = sessions.get(id);
  if (!sess) return;
  try {
    sess.pty.kill("SIGHUP");
  } catch {
    /* déjà mort */
  }
  sessions.delete(id);
  insertAuditEvent("terminal.session.close", actor, {
    sessionId: id,
    reason,
    durationMs: Date.now() - sess.createdAt,
  });
  log("terminal", { msg: "session closed", id, reason });
}

/** Force-close (test/shutdown). */
export function closeAllSessions(reason = "shutdown"): void {
  for (const id of Array.from(sessions.keys())) {
    closeTerminalSession(id, "system", reason);
  }
}

export function activeSessionCount(): number {
  return sessions.size;
}
