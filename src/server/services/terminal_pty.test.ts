// PR-UX-V2 — Tests unitaires de la sandbox du terminal intégré.
//
// On NE teste PAS le spawn pty réel (besoin d'un TTY + fork bash, bruit en
// CI). On teste l'unique fonction pure qui décide d'envoyer ou non au pty.

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  createSandboxInputGuard,
  isTerminalEnabled,
  terminalDisabledReason,
} from "./terminal_pty.ts";

// La route prod n'utilise plus checkSandbox mais le garde-fou à état : on
// teste donc le vrai chemin via une frame unique terminée par un newline.
const sb = (data: string) => createSandboxInputGuard().check(data);

describe("terminal_pty.sandbox guard", () => {
  let savedFlag: string | undefined;
  let savedDangerousProdFlag: string | undefined;
  let savedHostProdFlag: string | undefined;
  let savedNodeEnv: string | undefined;
  let savedTerminalEnabled: string | undefined;

  beforeEach(() => {
    savedFlag = process.env.BOBY_TERMINAL_ALLOW_DANGEROUS;
    savedDangerousProdFlag = process.env.BOBY_TERMINAL_ALLOW_DANGEROUS_IN_PROD;
    savedHostProdFlag = process.env.BOBY_TERMINAL_ALLOW_HOST_IN_PROD;
    savedNodeEnv = process.env.NODE_ENV;
    savedTerminalEnabled = process.env.BOBY_TERMINAL_ENABLED;
    delete process.env.BOBY_TERMINAL_ALLOW_DANGEROUS;
    delete process.env.BOBY_TERMINAL_ALLOW_DANGEROUS_IN_PROD;
    delete process.env.BOBY_TERMINAL_ALLOW_HOST_IN_PROD;
    delete process.env.NODE_ENV;
    delete process.env.BOBY_TERMINAL_ENABLED;
  });
  afterEach(() => {
    if (savedFlag === undefined) {
      delete process.env.BOBY_TERMINAL_ALLOW_DANGEROUS;
    } else {
      process.env.BOBY_TERMINAL_ALLOW_DANGEROUS = savedFlag;
    }
    if (savedDangerousProdFlag === undefined) {
      delete process.env.BOBY_TERMINAL_ALLOW_DANGEROUS_IN_PROD;
    } else {
      process.env.BOBY_TERMINAL_ALLOW_DANGEROUS_IN_PROD = savedDangerousProdFlag;
    }
    if (savedHostProdFlag === undefined) {
      delete process.env.BOBY_TERMINAL_ALLOW_HOST_IN_PROD;
    } else {
      process.env.BOBY_TERMINAL_ALLOW_HOST_IN_PROD = savedHostProdFlag;
    }
    if (savedNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = savedNodeEnv;
    }
    if (savedTerminalEnabled === undefined) {
      delete process.env.BOBY_TERMINAL_ENABLED;
    } else {
      process.env.BOBY_TERMINAL_ENABLED = savedTerminalEnabled;
    }
  });

  it("laisse passer une saisie clavier sans newline (édition en cours)", () => {
    const r = sb("rm -rf /");
    // Pas de \r ni de \n → passthrough (l'utilisateur peut encore corriger).
    assert.equal(r.ok, true);
  });

  it("bloque rm -rf / validé par enter", () => {
    const r = sb("rm -rf /\r");
    assert.equal(r.ok, false);
    assert.match(r.pattern ?? "", /rm/);
  });

  it("bloque une commande dangereuse saisie char-par-char puis enter", () => {
    const guard = createSandboxInputGuard();
    for (const ch of "rm -rf /") {
      assert.equal(guard.check(ch).ok, true);
    }
    const blocked = guard.check("\r");
    assert.equal(blocked.ok, false);
    assert.match(blocked.pattern ?? "", /rm/);
    assert.equal(guard.pending(), "rm -rf /");

    // Ctrl-C abandonne la ligne (reset propre) → on repart sur du sain.
    assert.equal(guard.check("\x03").ok, true);
    assert.equal(guard.pending(), "");
    assert.equal(guard.check("ls -la\r").ok, true);
  });

  it("backspace corrige la frappe linéaire avant l'enter", () => {
    const guard = createSandboxInputGuard();
    // « rm -rf X » puis backspace du X puis « / » → reconstruit « rm -rf / ».
    for (const ch of "rm -rf X") assert.equal(guard.check(ch).ok, true);
    assert.equal(guard.check("\x7f").ok, true); // DEL
    for (const ch of " /") assert.equal(guard.check(ch).ok, true);
    const blocked = guard.check("\r");
    assert.equal(blocked.ok, false);
    assert.match(blocked.pattern ?? "", /rm/);
  });

  it("bloque le réordonnancement curseur (Home/Ctrl-A) — TERM-01", () => {
    // Tape la queue « /», va en début de ligne (Ctrl-A = \x01), tape la tête
    // « rm -rf », Entrée. Le vrai bash reconstruit « rm -rf / » ; le garde-fou
    // ne peut plus reconstruire la ligne → refus fail-closed.
    const guard = createSandboxInputGuard();
    const r = guard.check(" /\x01rm -rf\r");
    assert.equal(r.ok, false);
    assert.match(r.pattern ?? "", /édition non linéaire/);
  });

  it("bloque le kill-ring yank (Ctrl-U puis Ctrl-Y) — TERM-03", () => {
    // mkfs… puis Ctrl-U (\x15, va dans le kill-ring) puis Ctrl-Y (\x19, yank).
    // Le pattern mkfs survit dans la reconstruction, et la ligne est taintée :
    // dans les deux cas → bloqué (avant le fix, \x15 vidait et ça passait).
    const guard = createSandboxInputGuard();
    const r = guard.check("mkfs.ext4 /dev/sda1\x15\x19\r");
    assert.equal(r.ok, false);
  });

  it("bloque la continuation backslash « rm -rf \\ » + entrée + « / »", () => {
    // bash joint les lignes (PS2) : un mot dangereux coupé sur le « \ » final
    // doit être reconstruit avant inspection, pas validé par segment.
    const split = createSandboxInputGuard();
    assert.equal(split.check("rm -rf \\\r").ok, true); // continuation, pas encore d'enter logique
    assert.equal(split.check("/\r").ok, false); // ligne logique « rm -rf / » → bloquée

    // Même attaque en une seule frame.
    const oneFrame = createSandboxInputGuard();
    assert.equal(oneFrame.check("rm -rf \\\r/\r").ok, false);

    // Une continuation bénigne reste autorisée.
    const benign = createSandboxInputGuard();
    assert.equal(benign.check("echo a \\\r").ok, true);
    assert.equal(benign.check("b\r").ok, true);
  });

  it("bloque l'échappement intra-token (\\/ et r\\m que bash dé-échappe)", () => {
    // bash exécute « rm -rf \/ » comme « rm -rf / » et « r\m » comme « rm ».
    assert.equal(sb("rm -rf \\/\r").ok, false);
    assert.equal(sb("r\\m -rf /\r").ok, false);
    assert.equal(sb("s\\udo reboot\n").ok, false);
  });

  it("bloque sudo", () => {
    const r = sb("sudo apt update\n");
    assert.equal(r.ok, false);
    assert.equal(r.pattern, "sudo");
  });

  it("bloque mkfs", () => {
    const r = sb("mkfs.ext4 /dev/sda1\n");
    assert.equal(r.ok, false);
    assert.equal(r.pattern, "mkfs");
  });

  it("bloque dd of=/dev/sdX", () => {
    const r = sb("dd if=/dev/zero of=/dev/sda bs=1M\n");
    assert.equal(r.ok, false);
  });

  it("bloque fork bomb", () => {
    const r = sb(":(){ :|:& };:\n");
    assert.equal(r.ok, false);
    assert.equal(r.pattern, "fork bomb");
  });

  it("bloque shutdown", () => {
    const r = sb("shutdown -h now\n");
    assert.equal(r.ok, false);
  });

  it("laisse passer ls -la (commande safe)", () => {
    const r = sb("ls -la\n");
    assert.equal(r.ok, true);
  });

  it("laisse passer git status (commande safe)", () => {
    const r = sb("git status\n");
    assert.equal(r.ok, true);
  });

  it("BOBY_TERMINAL_ALLOW_DANGEROUS=1 → tout passe", () => {
    process.env.BOBY_TERMINAL_ALLOW_DANGEROUS = "1";
    assert.equal(sb("rm -rf /\r").ok, true);
    assert.equal(sb("sudo rm /etc/passwd\n").ok, true);
    assert.equal(sb("mkfs.ext4 /dev/sda1\n").ok, true);
  });

  it("ignore BOBY_TERMINAL_ALLOW_DANGEROUS en production sans override dédié", () => {
    process.env.NODE_ENV = "production";
    process.env.BOBY_TERMINAL_ALLOW_DANGEROUS = "1";
    const r = sb("sudo reboot\n");
    assert.equal(r.ok, false);
    assert.match(r.pattern ?? "", /sudo/);

    process.env.BOBY_TERMINAL_ALLOW_DANGEROUS_IN_PROD = "1";
    assert.equal(sb("sudo reboot\n").ok, true);
  });

  it("désactive le terminal hôte en production sauf override explicite", () => {
    assert.equal(isTerminalEnabled(), false);
    assert.match(terminalDisabledReason() ?? "", /BOBY_TERMINAL_ENABLED/);

    process.env.BOBY_TERMINAL_ENABLED = "1";
    assert.equal(isTerminalEnabled(), true);

    process.env.NODE_ENV = "production";
    assert.equal(isTerminalEnabled(), false);
    assert.match(terminalDisabledReason() ?? "", /BOBY_TERMINAL_ALLOW_HOST_IN_PROD/);

    process.env.BOBY_TERMINAL_ALLOW_HOST_IN_PROD = "1";
    assert.equal(isTerminalEnabled(), true);
    assert.equal(terminalDisabledReason(), null);
  });
});
