// Persistance d'une mission d'évolution à travers un VRAI redémarrage : une
// instance laboratoire (tests/e2e/lab-server.mjs, buildApp complet, SQLite
// jetable) crée la mission, est arrêtée, puis relancée sur la MÊME base ; la
// seconde instance doit retrouver la conversation, la mission, le mode et
// l'objectif par HTTP. Aucune lecture de variable en mémoire : tout passe par
// le réseau et par un processus neuf. Aucun connecteur n'a de clé → 0 appel IA.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { labSpawnEnv } from "../e2e_lab_env.ts";
import { configFingerprint } from "../connectors/registry.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const LAB_SERVER = join(REPO, "tests/e2e/lab-server.mjs");
const PORT = 18_000 + (process.pid % 1_000);
const BASE = `http://127.0.0.1:${PORT}`;
const GOAL =
  "Persiste l'objectif d'évolution tel quel à travers un redémarrage du serveur boby.";

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      done(true);
    });
  });
}

async function waitForHealth(timeoutMs: number, logs: string[]): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/api/health`)).status === 200) return;
    } catch {
      /* pas encore écouté */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`instance labo injoignable après ${timeoutMs} ms\n${logs.join("").slice(-3000)}`);
}

test("mission d'évolution retrouvée après redémarrage sur la même base", { timeout: 180_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-evolve-restart-"));
  const keychainFile = join(scratch, "keychain", "secrets.json");
  mkdirSync(join(scratch, "keychain"), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  writeFileSync(
    keychainFile,
    JSON.stringify({
      "council-chat:auth-token": token,
      "council-chat:auth-token-created-at": new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
  chmodSync(keychainFile, 0o600);
  const dbPath = join(scratch, "restart.sqlite");
  const env = labSpawnEnv({
    port: PORT,
    dbPath,
    keychainFile,
    editorRoot: join(scratch, "editor"),
    logDir: join(scratch, "logs"),
    auditPath: join(scratch, "audit.jsonl"),
    workflowsDir: join(scratch, "workflows"),
    mediaDir: join(scratch, "media"),
    projectsRoot: join(scratch, "projects"),
    webDistDir: join(scratch, "web-dist"),
  });
  mkdirSync(join(scratch, "web-dist"), { recursive: true });

  const logs: string[] = [];
  let server: ChildProcess | null = null;
  const boot = async (): Promise<void> => {
    server = spawn(process.execPath, [LAB_SERVER], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout!.on("data", (d) => logs.push(String(d)));
    server.stderr!.on("data", (d) => logs.push(String(d)));
    await waitForHealth(60_000, logs);
  };
  const stop = async (): Promise<void> => {
    if (!server) return;
    server.kill("SIGTERM");
    if (!(await waitForExit(server, 8_000))) {
      server.kill("SIGKILL");
      await waitForExit(server, 2_000);
    }
    server = null;
  };

  try {
    await boot();
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200, "login labo");
    const cookie = /hermes_session=[^;]+/.exec(login.headers.get("set-cookie") ?? "")?.[0];
    assert.ok(cookie, "cookie de session");
    const headers = { cookie, "content-type": "application/json" };

    // Gouvernance armée directement dans la base labo (aucune API ne bascule
    // engine.enabled) — l'instance relit les settings à chaque requête.
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run("engine.enabled", "true");
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run("engine.plan_approval.enabled", "true");
    // BOBY-AUDIT-0004 : une mission « council » exige au moins un participant à
    // l'inférence validée, sinon elle est refusée en 409 au lieu d'être lancée
    // sans plan. On arme la santé PERSISTÉE d'un connecteur, comme le ferait une
    // sonde réussie. Aucun appel IA n'en découle : le binaire du connecteur est
    // absent de l'environnement labo, la planification échoue proprement et le
    // moteur bascule en exécution directe — le comportement que ce test exerce
    // depuis toujours, désormais franchement déclaré.
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
      "connector_inference_health",
      JSON.stringify({
        claude: {
          ok: true,
          available: true,
          authenticated: true,
          inference_tested: true,
          failed: false,
          tested_at: new Date().toISOString(),
          detail: "santé armée par le test (aucune sonde réelle)",
          // Le cache de disponibilité est scellé par l'empreinte de la
          // configuration fournisseur qui l'a produit : sans elle, il n'est pas
          // rechargeable — c'est précisément la protection contre une
          // disponibilité mesurée sous une AUTRE configuration. Le test scelle
          // donc son amorce avec l'empreinte de l'environnement du serveur.
          config_fingerprint: configFingerprint(env),
        },
      }),
    );
    db.close();

    const created = await fetch(`${BASE}/api/engine/evolve-self`, {
      method: "POST",
      headers,
      body: JSON.stringify({ goal: GOAL }),
    });
    const createdText = await created.text();
    assert.equal(created.status, 202, `evolve-self : ${createdText}`);
    const body = JSON.parse(createdText) as { mode: string; conversation_id: string; project_id: string };
    assert.equal(body.mode, "evolution");

    // La mission atteint la pause d'approbation dans la 1re instance.
    const deadline = Date.now() + 30_000;
    let before: { status: string; goal: string; mode: string } | undefined;
    while (Date.now() < deadline) {
      const r = await fetch(`${BASE}/api/engine/runs?conversation_id=${encodeURIComponent(body.conversation_id)}`, { headers });
      before = ((await r.json()) as { runs: { status: string; goal: string; mode: string }[] }).runs[0];
      if (before && before.status === "awaiting_plan_approval") break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(before?.status, "awaiting_plan_approval", "pause d'approbation avant redémarrage");

    // ── REDÉMARRAGE : processus tué, processus neuf, même base. ──
    await stop();
    await boot();

    const conv = await fetch(`${BASE}/api/conversations/${encodeURIComponent(body.conversation_id)}`, { headers });
    assert.equal(conv.status, 200, "conversation retrouvée après redémarrage");
    const convBody = (await conv.json()) as { conversation: { title: string; mode: string; project_id: string | null } };
    assert.equal(convBody.conversation.mode, "projet");
    assert.equal(convBody.conversation.project_id, body.project_id);
    assert.match(convBody.conversation.title, /Évolution de boby/);

    const runs = await fetch(`${BASE}/api/engine/runs?conversation_id=${encodeURIComponent(body.conversation_id)}`, { headers });
    const run = ((await runs.json()) as { runs: { mode: string; goal: string; status: string; project_id: string }[] }).runs[0];
    assert.ok(run, "mission retrouvée après redémarrage");
    assert.equal(run.mode, "evolution");
    assert.equal(run.goal, GOAL);
    assert.equal(run.project_id, body.project_id);
    // Le launcher labo n'appelle pas reconcileEngineRunsAtBoot (src/server/index.ts
    // seulement) : en prod ce statut deviendrait 'interrupted'. On consigne la
    // valeur observée sans la maquiller.
    assert.ok(
      ["awaiting_plan_approval", "interrupted"].includes(run.status),
      `statut après redémarrage inattendu : ${run.status}`,
    );
    console.log(`statut après redémarrage : ${run.status}`);
  } finally {
    await stop();
    rmSync(scratch, { recursive: true, force: true });
  }
});
