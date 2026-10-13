// Preuve labIsolated + fermeture propre. Serveur local uniquement, zéro provider.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";

import { labSpawnEnv } from "./e2e_lab_env.ts";

const LAB = resolve(import.meta.dirname, "../../tests/e2e/lab-server.mjs");
const APP = resolve(import.meta.dirname, "app.ts");

test("buildApp refuse labIsolated en production (source)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(APP, "utf8");
  assert.match(src, /labIsolated interdit en NODE_ENV=production/);
  assert.match(src, /if \(!opts\.labIsolated\) bootstrapToolsRegistry/);
});

test("lab-server SIGTERM : process mort, pas d'orphelin", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-lab-close-"));
  const keychainDir = join(scratch, "keychain");
  mkdirSync(keychainDir, { recursive: true, mode: 0o700 });
  const keychainFile = join(keychainDir, "secrets.json");
  writeFileSync(keychainFile, "{}", { mode: 0o600 });
  const port = 18791;
  const env = labSpawnEnv({
    port,
    dbPath: join(scratch, "e2e.sqlite"),
    keychainFile,
    editorRoot: join(scratch, "editor"),
    logDir: join(scratch, "logs"),
    auditPath: join(scratch, "audit.jsonl"),
    workflowsDir: join(scratch, "workflows"),
    mediaDir: join(scratch, "media"),
    projectsRoot: join(scratch, "projects"),
    webDistDir: join(scratch, "web-dist"),
  });
  const child = spawn(process.execPath, [LAB], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs: string[] = [];
  child.stdout?.on("data", (d) => logs.push(String(d)));
  child.stderr?.on("data", (d) => logs.push(String(d)));
  const started = Date.now();
  let up = false;
  while (Date.now() - started < 20_000) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`); // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- sonde loopback d'un serveur de test isolé
      if (r.status === 200) { up = true; break; }
    } catch { /* pas encore */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(up, true, `lab-server pas levé\n${logs.join("").slice(-2000)}`);
  child.kill("SIGTERM");
  const dead = await new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), 8_000);
    child.on("exit", () => { clearTimeout(t); resolve(true); });
  });
  if (!dead) child.kill("SIGKILL");
  assert.equal(dead, true, "lab-server n'a pas quitté après SIGTERM");
  assert.equal(child.exitCode === 0 || child.signalCode === "SIGTERM" || child.killed, true);
});
