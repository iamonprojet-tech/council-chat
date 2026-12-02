// Interface v2, écran « Le bureau » (spec 023) : labo partagé par les fichiers
// ui_v2_bureau*.e2e.test.mjs (chacun reste sous la limite de 180 s par fichier).
// Données semées : un run agentique en cours (Claude), un run qui attend votre
// accord (Gemini), une réponse déjà commencée (Kimi), un run terminé piloté par
// une mission (Codex), un débat (Codex et Kimi, événements WebSocket), une IA en
// limite (DeepSeek), une IA non connectée (Grok), un workflow en pause sans IA
// identifiée. Les connecteurs sont simulés : leur état de pause n'existe qu'en
// mémoire du serveur.

import { DatabaseSync } from "node:sqlite";
import { after, before } from "node:test";

import { CHEF_SPOT, deskSpot, SCENE_W, SCENE_H } from "../../src/web/lib/office_scene.ts";
import { startHarness } from "./harness.mjs";

let harness;
/** Labo propre à un fichier de tests (port dédié), semé au démarrage, rangé à la fin. */
export function setupLab(port) {
  before(async () => {
    harness = await startHarness({ port, fixtureConnector: true });
    seed();
  }, { timeout: 120_000 });
  after(async () => {
    if (harness) await harness.close();
  });
}

const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

function seed() {
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const run = db.prepare(`INSERT INTO agentic_runs
      (id,user_id,conversation_id,goal,model,status,iterations,tool_calls,created_at,updated_at,agent_ids_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    run.run("b-claude", "bibi", "agentic:b1", "Rédiger le devis Perrin", "opus", "running", 3, 7, at(360_000), at(5_000), '["claude"]');
    // Une réponse déjà commencée avant l'ouverture du bureau : relue depuis la conversation.
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("b-solo", "Relance Lefèvre", "direct", at(30_000), new Date(Date.now() + 3_600_000).toISOString());
    db.prepare(`INSERT INTO messages (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run("b-solo-1", "b-solo", "assistant", "kimi", "Kimi", 1, 1, "", "streaming", "{}", at(20_000));
    run.run("b-done", "bibi", "agentic:b3", "Migrer le cache", "openai/gpt-5", "done", 5, 12, at(900_000), at(600_000), '["codex"]');
    run.run("b-gemini", "bibi", "agentic:b2", "Trier les e-mails du matin", "google/gemini-2.5-pro", "needs_confirm", 2, 3, at(3_600_000), at(60_000), '["gemini"]');
    // Une tâche en attente doit porter une décision encore ouverte pour compter dans /api/day.
    db.prepare("INSERT INTO tools_pending_confirm(id,user_id,tool_id,args_json,risk_level,reason,status,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run("accord-bureau", "bibi", "fixture.lecture", "{}", "low", "Accord de démonstration", "pending", at(60_000), at(-3_600_000));
    db.prepare("UPDATE agentic_runs SET confirm_id=?, pending_tool_id=? WHERE id=?").run("accord-bureau", "fixture.lecture", "b-gemini");
  } finally {
    db.close();
  }
}

const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
const connector = (id, displayName, extra = {}) => ({
  id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true,
  supportsStreaming: true, enabled: true, request_ready: true, health: healthy, ...extra,
});
const CONNECTORS = () => [
  connector("claude", "Claude"), connector("codex", "Codex"), connector("gemini", "Gemini"), connector("kimi", "Kimi"),
  connector("deepseek_api", "DeepSeek (API)", { request_ready: false, health: { ...healthy, ok: false, failed: true, cooldownUntil: Date.now() + 40 * 60_000 } }),
  connector("grok_api", "Grok (API)", { enabled: false, request_ready: false }),
];
// En pause : seul état où la route d'arrêt existante interrompt vraiment le travail.
const WORKFLOW = { id: "wf-veille", title: "Veille des prix du chêne", status: "paused", current_step: 1, cost_usd: 0.04, cost_kind: "real",
  dag: [{ description: "Chercher les tarifs" }, { description: "Comparer" }, { description: "Résumer" }] };

export const json = (route, body) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });

/** Page v2 ouverte sur Le bureau, connecteurs simulés, socket interceptée pour y pousser des événements. */
export async function goBureau(page, width) {
  const side = page.locator(".v2-side");
  if (width < 900) { await page.getByRole("button", { name: "Ouvrir le menu" }).click(); await page.waitForTimeout(400); }
  await side.getByRole("button", { name: "Travaux" }).click();
  // v3 (allumée par défaut) : « Le bureau » est un onglet de Travaux, le menu se referme seul ; v2 : une entrée du menu, à rouvrir.
  const entry = page.locator("button, [role=tab], a").filter({ hasText: /^Le bureau$/ }).first();
  if (width < 900) {
    await page.locator("[aria-label='Ouvrir le menu'][aria-expanded=false]").waitFor();
    if (!(await entry.waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false))) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  }
  await entry.click();
  await page.locator(".v2-roster").waitFor();
}

export async function openBureau({ width = 1440, height = 900, seasonal = false, before: prepare } = {}) {
  const box = { socket: null, cancelled: [] };
  const { ctx, page } = await harness.newPage({
    width, height,
    beforeGoto: async (p) => {
      // Une neige animée n’est pas un signe d’activité d’une IA. Les cas saisonniers l’activent explicitement.
      if (!seasonal) await p.addInitScript(() => localStorage.setItem("boby.bureau.events", "0"));
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: CONNECTORS() }));
      await p.route(/\/api\/workflows(?:\?|$)/, (r) => json(r, { ok: true, workflows: box.cancelled.length ? [] : [WORKFLOW] }));
      await p.route(/\/api\/workflows\/[^/]+\/cancel$/, (r) => { box.cancelled.push(r.request().url()); return json(r, { ok: true }); });
      await p.routeWebSocket(/\/ws$/, (ws) => { ws.connectToServer(); box.socket = ws; });
      if (prepare) await prepare(p);
    },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.locator(".bclaude.bclaude--v2 .bclaude__top").waitFor();
  await goBureau(page, width);
  return { ctx, page, errors, box };
}

const created = (id, author, round, status = "streaming") => JSON.stringify({ type: "message.created", message: {
  id, conversation_id: "conv-debat", role: "assistant", author_id: author, author_name: author, tier: 1, round,
  content: "", status, meta: {}, thinking: null, created_at: new Date().toISOString(),
} });

export function startDebate(box) {
  box.socket.send(created("m-codex", "codex", 2));
  box.socket.send(created("m-kimi", "kimi", 2));
}

export const tag = (page, key) => page.locator(`.v2-otag[data-agent="${key}"]`);
export const row = (page, key) => page.locator(`.v2-rrow[data-agent="${key}"]`);
/** Centre du personnage à son poste dans la carte courante, converti en coordonnées de la fenêtre. */
export async function seatedPoint(page, key) {
  const scene = page.locator(".v2-office canvas");
  await scene.scrollIntoViewIfNeeded();
  const canvas = await scene.boundingBox();
  const spot = key === "vous" ? CHEF_SPOT : deskSpot(key);
  return { x: canvas.x + (spot.x + 8) * canvas.width / SCENE_W, y: canvas.y + (spot.y + 10) * canvas.height / SCENE_H };
}

export const canvasShot = (page) => page.locator(".v2-office canvas").evaluate((c) => c.toDataURL());

// ── Scénario réel d'événements (bulles d'action, vidéo du point de contrôle) : Claude lit, écrit,
// demande un accord, est refusée puis livre (« a terminé, à relire ») ; Gemini cherche, Kimi réfléchit.
// Formes exactes émises par le serveur (cli.hook et cli.state avec `agent`, agentic.tool).
const hookEvent = (toolName, extra) => ({ type: "cli.hook", runId: "chat-lab", kind: "chat", agent: "claude", seq: 1, ts: new Date().toISOString(), event: "PreToolUse", toolName, ...extra });
export const SCENARIO = [
  [hookEvent("Read", { decision: "allow", object: "devis-perrin.pdf" }), "claude", "lit devis-perrin.pdf"],
  [{ type: "agentic.tool", runId: "b-gemini", agentIds: ["gemini"], fnName: "tavily__search", phase: "start", at: new Date().toISOString() }, "gemini", "cherche sur le web"],
  [{ type: "message.thinking", messageId: "b-solo-1", delta: "texte du modèle jamais affiché" }, "kimi", "."],
  [hookEvent("Edit", { decision: "allow", object: "devis-perrin.md" }), "claude", "modifie devis-perrin.md"],
  [{ type: "cli.state", runId: "chat-lab", agent: "claude", state: "waiting_permission" }, "claude", "attend votre feu vert"],
  [hookEvent("Bash", { decision: "deny" }), "claude", "action refusée par boby"],
  [{ type: "cli.state", runId: "chat-lab", agent: "claude", state: "stopped" }, "claude", "a terminé, à relire"],
];
/** Joue le scénario ; `gapMs` ≥ 1 500 (une bulle par IA au plus toutes les 1,5 s) ; `onStep` après chaque envoi. */
export async function playScenario(box, { gapMs = 1_700, onStep } = {}) {
  for (const [event, agent, expected] of SCENARIO) {
    box.socket.send(JSON.stringify(event));
    if (onStep) await onStep(agent, expected);
    await new Promise((resolve) => setTimeout(resolve, gapMs));
  }
}
