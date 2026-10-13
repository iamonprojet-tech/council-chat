#!/usr/bin/env node
// Preuve de bout en bout : boby lancé localement (vrai `buildApp` de src/server/app.ts, comme
// index.ts, sans le cycle de vie Docker des jobs que cette preuve n'exerce pas ; base et
// données jetables, coffre de jeton isolé), conversation réelle, `$grill-me` envoyé par la
// WebSocket du cockpit au membre `claude` du council (CLI officiel, abonnement de la
// machine), réponse capturée. Hors `npm test`.
//
//   node tests/eval/skills_library/e2e.ts [--model haiku] [--out <fichier.md>]
//
// Étapes : démarrage → la bibliothèque est copiée et naît draft → login → activation de
// grill-me + gate skills.enabled par l'API → POST /api/conversations → `send` en mode
// direct → collecte des chunks jusqu'à `turn.complete` → fiche de la skill (invoke_count).

import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import WebSocket from "ws";

const { values } = parseArgs({
  options: {
    model: { type: "string", default: "haiku" },
    port: { type: "string", default: "8797" },
    out: { type: "string", default: "tests/eval/skills_library/results/e2e-grill-me.md" },
  },
});

const REPO = resolve(import.meta.dirname, "../../..");
const port = Number(values.port);
const base = `http://127.0.0.1:${port}`;
const scratch = mkdtempSync(join(tmpdir(), "boby-skills-e2e-"));
const keychainFile = join(scratch, "secrets.json");
const token = randomBytes(32).toString("base64url");
writeFileSync(keychainFile, JSON.stringify({
  "council-chat:auth-token": token,
  "council-chat:auth-token-created-at": new Date().toISOString(),
}), { mode: 0o600 });
for (const d of ["logs", "workflows", "media", "projects", "editor", "web"]) mkdirSync(join(scratch, d), { recursive: true });

// Environnement figé AVANT tout import applicatif (même liste que le lanceur e2e), plus le
// PATH du CLI `claude` et le vrai HOME (authentification de l'abonnement).
Object.assign(process.env, {
  PATH: [dirname(process.execPath), `${process.env.HOME}/.local/bin`, "/usr/bin", "/bin"].join(":"),
  NODE_ENV: "test",
  COUNCIL_PORT: String(port),
  COUNCIL_COOKIE_SECURE: "false",
  BOBY_DB_PATH: join(scratch, "council.sqlite"),
  BOBY_DATA_ROOT: scratch,
  BOBY_KEYCHAIN_FILE: keychainFile,
  BOBY_EDITOR_ROOT: join(scratch, "editor"),
  BOBY_LOG_DIR: join(scratch, "logs"),
  BOBY_AUDIT_JSONL_PATH: join(scratch, "audit.jsonl"),
  BOBY_WORKFLOWS_DIR: join(scratch, "workflows"),
  BOBY_MEDIA_DIR: join(scratch, "media"),
  BOBY_PROJECTS_ROOT: join(scratch, "projects"),
  BOBY_WEB_DIST_DIR: join(scratch, "web"),
  BOBY_MEMORY_V2_BOOT_INDEX: "0",
  BOBY_EVAL_MODE: "0",
  CLAUDE_CLI_MODEL: values.model!,
});
process.chdir(REPO);

const { buildApp } = await import("../../../src/server/app.ts");
const { app } = await buildApp({ port });
await app.listen({ port, host: "127.0.0.1" });

async function waitHealth(): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch { /* pas encore prêt */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("serveur injoignable");
}

let cookie = "";
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), origin: base },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = r.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0]!;
  const json = await r.json();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(json)}`);
  return json;
}

const PLAN =
  "Challenge mon plan : je veux migrer la base de facturation de notre SaaS de MySQL 5.7 vers PostgreSQL 16 " +
  "en un week-end, sans interruption pour les clients. Dump complet le samedi, import le dimanche, bascule lundi matin.";

try {
  await waitHealth();
  await api("POST", "/api/auth/login", { token });
  const before = await api("GET", "/api/skills");
  const bundled = (before.skills as Array<{ name: string; status: string }>).map((s) => `${s.name}:${s.status}`);
  await api("POST", "/api/skills/grill-me/activate");
  await api("POST", "/api/skills/settings", { enabled: true });
  const conv = await api("POST", "/api/conversations", { title: "e2e $grill-me", mode: "direct" });

  const text = `$grill-me ${PLAN}`;
  const reply = await new Promise<{ author: string; content: string; status: string }>((resolveReply, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: base } });
    const messages = new Map<string, { author: string; content: string; status: string; role: string }>();
    const timer = setTimeout(() => reject(new Error("pas de turn.complete en 300 s")), 300_000);
    ws.on("open", () => ws.send(JSON.stringify({ type: "send", conversationId: conv.id, mode: "direct", text, participantIds: ["claude"] })));
    ws.on("message", (raw) => {
      const ev = JSON.parse(String(raw));
      if (ev.type === "message.created") {
        messages.set(ev.message.id, { author: ev.message.author_name, content: ev.message.content ?? "", status: ev.message.status, role: ev.message.role });
      } else if ((ev.type === "message.chunk" || ev.type === "message.chunk.batch") && messages.has(ev.messageId)) {
        messages.get(ev.messageId)!.content += ev.delta;
      } else if (ev.type === "message.done" && messages.has(ev.messageId)) {
        messages.get(ev.messageId)!.status = ev.status;
      } else if (ev.type === "error") {
        clearTimeout(timer);
        reject(new Error(`erreur serveur : ${ev.message}`));
      } else if (ev.type === "turn.complete" && ev.conversationId === conv.id) {
        clearTimeout(timer);
        ws.close();
        const assistant = [...messages.values()].find((m) => m.role !== "user" && m.author !== "Vous");
        if (!assistant) reject(new Error("aucune réponse d'assistant"));
        else if (assistant.status !== "done" || assistant.content.trim().length === 0) {
          reject(new Error(`réponse non valide (statut ${assistant.status}) : ${assistant.content.slice(0, 200)}`));
        } else resolveReply(assistant);
      }
    });
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
  });

  const skill = await api("GET", "/api/skills/grill-me");
  if (skill.skill.invoke_count < 1 || skill.skill.inject_count < 1) {
    throw new Error(`grill-me non appliquée : invoke_count ${skill.skill.invoke_count}, inject_count ${skill.skill.inject_count}`);
  }
  const md = [
    "# Preuve de bout en bout — `$grill-me` dans boby lancé localement",
    "",
    `Date : ${new Date().toISOString()}. Serveur : \`buildApp\` de src/server/app.ts (port ${port}), base et données jetables, membre \`claude\` du council (CLI officiel, \`CLAUDE_CLI_MODEL=${values.model}\`).`,
    "",
    `Bibliothèque au démarrage (GET /api/skills) : ${bundled.join(", ")}.`,
    "",
    `Après activation et envoi : \`grill-me\` statut \`${skill.skill.status}\`, version ${skill.skill.version}, invoke_count ${skill.skill.invoke_count}, inject_count ${skill.skill.inject_count}.`,
    "",
    "## Message envoyé (WebSocket `send`, mode direct, participant `claude`)",
    "",
    "```text",
    text,
    "```",
    "",
    `## Réponse capturée (${reply.author}, statut ${reply.status})`,
    "",
    reply.content,
    "",
  ].join("\n");
  writeFileSync(resolve(REPO, values.out!), md);
  process.stdout.write(md);
} finally {
  await app.close();
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(0);
