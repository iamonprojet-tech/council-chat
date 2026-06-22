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
import { scrubbedEnv } from "./env_scrub.ts";
import { log } from "../logger.ts";

const ENV_FLAG = "BOBY_TERMINAL_ENABLED";
const DANGEROUS_FLAG = "BOBY_TERMINAL_ALLOW_DANGEROUS";
const ALLOW_HOST_IN_PROD_FLAG = "BOBY_TERMINAL_ALLOW_HOST_IN_PROD";
const ALLOW_DANGEROUS_IN_PROD_FLAG = "BOBY_TERMINAL_ALLOW_DANGEROUS_IN_PROD";

export function isTerminalEnabled(): boolean {
  return terminalDisabledReason() === null;
}

export function terminalDisabledReason(): string | null {
  if (process.env[ENV_FLAG] !== "1") return `${ENV_FLAG} != 1`;
  if (
    process.env.NODE_ENV === "production" &&
    process.env[ALLOW_HOST_IN_PROD_FLAG] !== "1"
  ) {
    return `${ALLOW_HOST_IN_PROD_FLAG} != 1 in production`;
  }
  return null;
}

function dangerousAllowed(): boolean {
  if (
    process.env.NODE_ENV === "production" &&
    process.env[ALLOW_DANGEROUS_IN_PROD_FLAG] !== "1"
  ) {
    return false;
  }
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

function inspectCommand(command: string): SandboxResult {
  // bash retire un backslash qui échappe un caractère (hors quotes) avant
  // d'exécuter : « rm -rf \/ » devient « rm -rf / », « r\m » devient « rm ».
  // On dé-échappe la ligne reconstruite pour matcher ce que bash exécutera
  // réellement, sinon un « \ » glissé dans un mot dangereux passerait.
  const deEscaped = command.replace(/\\(.)/g, "$1");
  for (const { re, label } of DANGEROUS_PATTERNS) {
    if (re.test(deEscaped)) return { ok: false, pattern: label };
  }
  return { ok: true };
}

export interface SandboxInputGuard {
  check(data: string): SandboxResult;
  pending(): string;
  reset(): void;
}

// Touche d'édition non linéaire détectée (curseur, kill-ring, séquence ESC).
const NON_LINEAR_EDIT = "édition non linéaire (curseur/kill-ring) — retape la commande";

/**
 * Garde-fou à état sur le flux d'entrée du pty, frame par frame.
 *
 * Reconstruit la ligne en cours (`pending`) pour inspecter la commande à
 * l'Entrée, et PAS au milieu de la frappe (sinon on bloquerait l'édition).
 *
 * Limite assumée : reconstruire le buffer readline depuis les octets bruts
 * est ingagnable (kill-ring, historique, vi-mode, complétion). On ne modélise
 * donc QUE l'édition linéaire (frappe + backspace + Ctrl-C qui abandonne la
 * ligne). Dès qu'un octet de contrôle non modélisé apparaît (flèches, Home/
 * Ctrl-A, Ctrl-U/Ctrl-Y, toute séquence ESC), la reconstruction n'est plus
 * fiable : on marque la ligne `tainted` et on REFUSE l'Entrée par précaution
 * (fail-closed). Ferme les contournements par réordonnancement curseur et par
 * kill-ring/yank. Contrepartie : une ligne rappelée via flèche-haut (historique)
 * est bloquée — l'utilisateur retape, ou met BOBY_TERMINAL_ALLOW_DANGEROUS=1.
 */
export function createSandboxInputGuard(): SandboxInputGuard {
  let pending = "";
  let tainted = false;
  return {
    check(data: string): SandboxResult {
      if (dangerousAllowed()) return { ok: true };
      let next = pending;
      let nextTainted = tainted;
      for (const ch of data) {
        const code = ch.charCodeAt(0);
        if (ch === "\r" || ch === "\n") {
          // Continuation bash : un backslash final en nombre IMPAIR échappe le
          // newline (PS2) → la commande logique continue sur la suite. On ne
          // valide donc pas encore : on retire le backslash d'échappement et on
          // accumule, sinon un mot dangereux coupé sur le « \ » passerait
          // (« rm -rf \ » + entrée + « / » → bash exécute « rm -rf / »).
          const trailingBackslashes = next.length - next.replace(/\\+$/, "").length;
          if (trailingBackslashes % 2 === 1) {
            next = next.slice(0, -1);
            continue;
          }
          const verdict = inspectCommand(`${next}\n`);
          if (!verdict.ok) return verdict;
          if (nextTainted) return { ok: false, pattern: NON_LINEAR_EDIT };
          next = "";
          nextTainted = false;
        } else if (ch === "\x03") {
          // Ctrl-C : SIGINT, la ligne est abandonnée (rien de récupérable).
          next = "";
          nextTainted = false;
        } else if (ch === "\b" || ch === "\x7f") {
          // Backspace : fiable uniquement en frappe linéaire (cf tainted).
          next = next.slice(0, -1);
        } else if (code < 0x20 || code === 0x7f || ch === "\x1b") {
          // Octet de contrôle / séquence ESC non modélisé (flèches, Home,
          // Ctrl-A/U/Y/K/W…) → la reconstruction n'est plus fiable.
          nextTainted = true;
        } else {
          next += ch;
        }
      }
      pending = next;
      tainted = nextTainted;
      return { ok: true };
    },
    pending() {
      return pending;
    },
    reset() {
      pending = "";
      tainted = false;
    },
  };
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
