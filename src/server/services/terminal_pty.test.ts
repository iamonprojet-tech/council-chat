// PR-UX-V2 — Tests unitaires de la sandbox du terminal intégré.
//
// On NE teste PAS le spawn pty réel (besoin d'un TTY + fork bash, bruit en
// CI). On teste l'unique fonction pure qui décide d'envoyer ou non au pty.

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";

import { checkSandbox } from "./terminal_pty.ts";

describe("terminal_pty.checkSandbox", () => {
  let savedFlag: string | undefined;

  beforeEach(() => {
    savedFlag = process.env.BOBY_TERMINAL_ALLOW_DANGEROUS;
    delete process.env.BOBY_TERMINAL_ALLOW_DANGEROUS;
  });
  afterEach(() => {
    if (savedFlag === undefined) {
      delete process.env.BOBY_TERMINAL_ALLOW_DANGEROUS;
    } else {
      process.env.BOBY_TERMINAL_ALLOW_DANGEROUS = savedFlag;
    }
  });

  it("laisse passer une saisie clavier sans newline (édition en cours)", () => {
    const r = checkSandbox("rm -rf /");
    // Pas de \r ni de \n → passthrough (l'utilisateur peut encore corriger).
    assert.equal(r.ok, true);
  });

  it("bloque rm -rf / validé par enter", () => {
    const r = checkSandbox("rm -rf /\r");
    assert.equal(r.ok, false);
    assert.match(r.pattern ?? "", /rm/);
  });

  it("bloque sudo", () => {
    const r = checkSandbox("sudo apt update\n");
    assert.equal(r.ok, false);
    assert.equal(r.pattern, "sudo");
  });

  it("bloque mkfs", () => {
    const r = checkSandbox("mkfs.ext4 /dev/sda1\n");
    assert.equal(r.ok, false);
    assert.equal(r.pattern, "mkfs");
  });

  it("bloque dd of=/dev/sdX", () => {
    const r = checkSandbox("dd if=/dev/zero of=/dev/sda bs=1M\n");
    assert.equal(r.ok, false);
  });

  it("bloque fork bomb", () => {
    const r = checkSandbox(":(){ :|:& };:\n");
    assert.equal(r.ok, false);
    assert.equal(r.pattern, "fork bomb");
  });

  it("bloque shutdown", () => {
    const r = checkSandbox("shutdown -h now\n");
    assert.equal(r.ok, false);
  });

  it("laisse passer ls -la (commande safe)", () => {
    const r = checkSandbox("ls -la\n");
    assert.equal(r.ok, true);
  });

  it("laisse passer git status (commande safe)", () => {
    const r = checkSandbox("git status\n");
    assert.equal(r.ok, true);
  });

  it("BOBY_TERMINAL_ALLOW_DANGEROUS=1 → tout passe", () => {
    process.env.BOBY_TERMINAL_ALLOW_DANGEROUS = "1";
    assert.equal(checkSandbox("rm -rf /\r").ok, true);
    assert.equal(checkSandbox("sudo rm /etc/passwd\n").ok, true);
    assert.equal(checkSandbox("mkfs.ext4 /dev/sda1\n").ok, true);
  });
});
