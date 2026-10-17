// Jauges de crédits et d'abonnements : chaque source avec un faux CLI ou un faux
// fournisseur (aucune vraie clé, aucun vrai réseau), cache, échecs → `inconnu`
// sans fuite de clé, grand livre horaire au jour et au mois de Paris, route
// authentifiée et événement `quota.update`.
import "../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import Fastify from "fastify";

const SENTINEL = "sentinelle-cle-quota-factice-0001";
const TMP = mkdtempSync(join(tmpdir(), "boby-quotas-"));
for (const k of ["DEEPSEEK_API_KEY", "MOONSHOT_API_KEY", "OPENROUTER_API_KEY", "GLM_API_KEY", "ZAI_API_KEY"]) delete process.env[k];
const NOW_S = Math.floor(Date.now() / 1000);
const R5H = NOW_S + 3600;
const R7D = NOW_S + 3 * 86_400;

// Faux app-server Codex : lit stdin ligne à ligne (jamais d'EPIPE), journalise chaque lancement.
const CODEX = join(TMP, "codex-fixture");
const CODEX_LOG = join(TMP, "codex-launches.log");
writeFileSync(CODEX, `#!${process.execPath}
const fs = require("node:fs");
const mode = process.env.CODEX_FAKE_MODE || "chatgpt";
fs.appendFileSync(${JSON.stringify(CODEX_LOG)}, mode + "\\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ id: m.id, result: {} });
  if (m.method === "account/read") return send({ id: m.id, result: { account:
    mode === "absent" ? null : mode === "apikey" ? { type: "apiKey" } : { type: "chatgpt", email: "x@example.test", planType: "plus" } } });
  if (m.method !== "account/rateLimits/read") return;
  if (mode === "error") return send({ id: m.id, error: { code: -1, message: "refus" } });
  send({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 31, windowDurationMins: 10080, resetsAt: ${R7D} }, secondary: null, planType: null } } });
  send({ id: m.id, result: {
    rateLimits: { primary: { usedPercent: 32, windowDurationMins: 10080, resetsAt: ${R7D} }, secondary: { usedPercent: 5.25, windowDurationMins: 300, resetsAt: ${R5H} },
      credits: { hasCredits: true, unlimited: false, balance: "10" }, planType: "pro" },
    rateLimitResetCredits: { availableCount: 3, credits: null } } });
});
`, { mode: 0o700 });
process.env.CODEX_CLI = CODEX;

// Faux CLI claude : vide stdin, puis émet le flux stream-json observé (étude §1, ligne B).
const CLAUDE = join(TMP, "claude-fixture");
writeFileSync(CLAUDE, `#!${process.execPath}
try { require("node:fs").readFileSync(0); } catch {}
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init" });
out({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour",
  unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: ${R5H} }, seven_day: { utilization: 0.59, resetsAt: ${R7D} } },
  overageStatus: "rejected" } });
out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "ok" } } });
out({ type: "result", subtype: "success", is_error: false, result: "ok" });
`, { mode: 0o700 });
process.env.CLAUDE_CLI = CLAUDE;
process.env.CODEX_HOME = TMP; // empreinte de connexion Codex : jamais le vrai ~/.codex

// Le grand livre horaire reprend, à sa création, la dépense déjà comptée par jour UTC.
const { db, DB_PATH } = await import("../db.ts");
// Base partagée par dossier (test-all.mjs) : un autre fichier a pu créer la table avant.
db.exec("DROP TABLE IF EXISTS agent_spend_hourly");
db.prepare("INSERT INTO daily_agent_calls (day_key, agent, kind, count, estimated_usd) VALUES (?, ?, ?, 1, ?)").run("2026-10-02", "gemini", "council", 0.4);
const budget = await import("../billing/budget.ts");
const quotas = await import("./quotas.ts");
const { ClaudeCliConnector } = await import("../connectors/claude-cli.ts");
const { CodexConnection } = await import("../connectors/codex_connection.ts");
const { registerUsageRoutes } = await import("../routes/usage.ts");
type ServerEvent = import("../protocol.ts").ServerEvent;
type ProviderQuota = import("./quotas.ts").ProviderQuota;

const CONNECTORS = [
  { id: "claude", displayName: "Claude", kind: "cli" },
  { id: "codex", displayName: "Codex", kind: "cli" },
  { id: "gemini", displayName: "Gemini", kind: "cli" },
  { id: "kimi", displayName: "Kimi", kind: "cli" },
  { id: "deepseek_api", displayName: "DeepSeek", kind: "http" },
  { id: "glm_api", displayName: "GLM", kind: "http" },
  { id: "grok_api", displayName: "Grok", kind: "cli" },
  { id: "boby-local", displayName: "IA locale", kind: "http" },
];
const emitted: ServerEvent[] = [];
const configure = (): void => quotas.configureQuotas({ emit: (e) => { emitted.push(e); }, connectors: () => CONNECTORS });

// Faux fournisseurs HTTP : aucun appel réseau réel n'est possible.
const realFetch = globalThis.fetch;
type Call = { url: string; auth: string | undefined; redirect: RequestRedirect | undefined };
const calls: Call[] = [];
let respond: (url: string) => Response | Promise<Response> = (url) => { throw new Error(`réseau interdit : ${url}`); };
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization, redirect: init?.redirect });
  return respond(url);
}) as typeof fetch;
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

after(() => {
  globalThis.fetch = realFetch;
  rmSync(TMP, { recursive: true, force: true });
});
beforeEach(() => {
  quotas._resetQuotasForTest();
  configure();
  emitted.length = 0;
  calls.length = 0;
  respond = (url) => { throw new Error(`réseau interdit : ${url}`); };
  for (const k of ["DEEPSEEK_API_KEY", "MOONSHOT_API_KEY", "OPENROUTER_API_KEY", "GLM_API_KEY", "ZAI_API_KEY", "CODEX_FAKE_MODE"]) delete process.env[k];
  rmSync(CODEX_LOG, { force: true });
});

const provider = (all: ProviderQuota[], id: string): ProviderQuota => {
  const found = all.find((p) => p.id === id);
  assert.ok(found, `${id} absent`);
  return found;
};
const updatesFor = (id: string): ProviderQuota[] =>
  emitted.flatMap((e) => (e.type === "quota.update" && e.provider.id === id ? [e.provider] : []));
const launches = (): number => (existsSync(CODEX_LOG) ? readFileSync(CODEX_LOG, "utf8").trim().split("\n").length : 0);
const iso = (s: number): string => new Date(s * 1000).toISOString();

test("grand livre horaire : reprise des jours UTC à midi, puis jour et mois de Paris exacts", () => {
  assert.deepEqual(budget.getHourlySpendSince("2026-10-02T00").map((r) => ({ ...r })), [{ hour_utc: "2026-10-02T12", agent: "gemini", usd: 0.4 }]);
  db.prepare("DELETE FROM agent_spend_hourly").run();
  const row = db.prepare("INSERT INTO agent_spend_hourly (hour_utc, agent, usd) VALUES (?, ?, ?)");
  row.run("2026-09-30T21", "claude", 100); // 23 h à Paris le 30 septembre : hors du mois
  row.run("2026-09-30T22", "claude", 1); // minuit à Paris le 1er octobre
  row.run("2026-10-13T21", "claude", 2); // 23 h à Paris le 13 octobre
  row.run("2026-10-13T22", "claude", 4); // minuit à Paris le 14 octobre
  row.run("2026-10-14T09", "codex", 8);
  row.run("2026-11-01T00", "codex", 50); // mois suivant
  const spend = quotas.parisSpend(Date.parse("2026-10-14T10:00:00Z"));
  assert.deepEqual(spend.today, { claude: 4, codex: 8 });
  assert.deepEqual(spend.month, { claude: 7, codex: 8 });
});

test("grand livre horaire : appels comptés ajoutés, une correction ne passe jamais sous zéro", (t) => {
  db.prepare("DELETE FROM agent_spend_hourly").run();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-14T09:30:00Z") });
  budget.recordAgentCall("kimi", "council", 0.25);
  budget.recordAgentCallCost("kimi", "council", -1, true);
  budget.recordAgentCallCost("codex", "agentic", 0.5, false);
  const rows = budget.getHourlySpendSince("2026-10-14T09").sort((a, b) => a.agent.localeCompare(b.agent));
  assert.deepEqual(rows.map((r) => [r.hour_utc, r.agent, r.usd]), [["2026-10-14T09", "codex", 0.5], ["2026-10-14T09", "kimi", 0]]);
});

test("grand livre horaire : une correction reçue après minuit à Paris reste à l'heure de son estimation", (t) => {
  db.prepare("DELETE FROM agent_spend_hourly").run();
  const estimatedAt = "2026-10-13T21:59:59.000Z"; // 23 h 59 à Paris
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(estimatedAt) });
  budget.recordAgentCall("claude", "pipeline", 0.05);
  t.mock.timers.tick(2_000); // 0 h 00 à Paris, le 14 : un autre appel du même agent commence
  budget.recordAgentCall("claude", "council", 0.03);
  budget.recordAgentCallCost("claude", "pipeline", -0.04, true, estimatedAt);
  const rows = budget.getHourlySpendSince("2026-10-13T00").map((r) => [r.hour_utc, Math.round(r.usd * 1e6) / 1e6]);
  assert.deepEqual(rows.sort(), [["2026-10-13T21", 0.01], ["2026-10-13T22", 0.03]]);
  const spend = quotas.parisSpend(Date.now());
  assert.ok(Math.abs((spend.today.claude ?? 0) - 0.03) < 1e-9, `jour : ${spend.today.claude}`);
  assert.ok(Math.abs((spend.month.claude ?? 0) - 0.04) < 1e-9, `mois : ${spend.month.claude}`);
});

test("Claude : rate_limit_event du faux CLI capté par le connecteur, fenêtres 5 h et 7 j relevées", async () => {
  const connector = new ClaudeCliConnector();
  const handle = await connector.sendMessage({ prompt: "dis ok", history: [] });
  let text = "";
  for await (const chunk of connector.fetchReply(handle)) text += chunk.delta;
  assert.equal(text, "ok");
  const claude = provider((await quotas.getUsageQuotas()).providers, "claude");
  assert.equal(claude.source, "releve");
  assert.equal(claude.mode, "abonnement");
  assert.deepEqual(claude.windows, [
    { label: "Session de 5 h", used_pct: 20, resets_at: iso(R5H) },
    { label: "Semaine", used_pct: 59, resets_at: iso(R7D) },
  ]);
  assert.equal(typeof claude.read_at, "string");
  assert.deepEqual(updatesFor("claude").map((p) => p.windows.length), [2], "un seul événement, état complet");
});

test("Claude : mise à jour partielle fusionnée, état identique sans événement, fenêtre échue retirée", async () => {
  const event = (info: Record<string, unknown>) => ({ type: "rate_limit_event", rate_limit_info: info });
  quotas.observeClaudeRateLimit(event({ unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: R5H }, seven_day: { utilization: 0.59, resetsAt: R7D } } }));
  quotas.observeClaudeRateLimit(event({ unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: R5H }, seven_day: { utilization: 0.59, resetsAt: R7D } } }));
  assert.equal(updatesFor("claude").length, 1, "même état : aucun second événement");
  quotas.observeClaudeRateLimit(event({ status: "allowed", rateLimitType: "five_hour", utilization: 0.3, resetsAt: R5H }));
  quotas.observeClaudeRateLimit(event({ unifiedWindows: { seven_day_opus: { utilization: 1.5, resetsAt: R7D } } }));
  for (const junk of [null, {}, event({ status: "rejected" }), event({ unifiedWindows: { "x y": { utilization: 0.1 } } }),
    event({ rateLimitType: "five_hour", utilization: "0.9" })]) quotas.observeClaudeRateLimit(junk);
  assert.equal(updatesFor("claude").length, 3, "un événement par état réellement changé");
  let claude = provider((await quotas.getUsageQuotas()).providers, "claude");
  assert.deepEqual(claude.windows.map((w) => [w.label, w.used_pct]), [["Session de 5 h", 30], ["Semaine", 59], ["Semaine (opus)", 100]]);
  quotas._resetQuotasForTest();
  quotas.observeClaudeRateLimit(event({ unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: NOW_S - 60 } } }));
  claude = provider((await quotas.getUsageQuotas()).providers, "claude");
  assert.deepEqual(claude.windows, []);
  assert.equal(claude.source, "compte", "fenêtre échue : retour à la dépense comptée");
});

test("Codex : account/read puis account/rateLimits/read du faux app-server, une seule lecture tant que le cache vit", async () => {
  const first = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.equal(first.source, "releve");
  assert.equal(first.mode, "abonnement");
  assert.equal(first.plan, "pro");
  assert.deepEqual(first.windows, [
    { label: "Semaine", used_pct: 32, resets_at: iso(R7D) },
    { label: "Session de 5 h", used_pct: 5.3, resets_at: iso(R5H) },
  ]);
  assert.equal(first.detail, "Remises à zéro gratuites disponibles : 3.");
  assert.equal(typeof first.spent_today_usd, "number");
  await quotas.getUsageQuotas();
  assert.equal(launches(), 1, "cache : pas de second lancement");
  assert.equal(updatesFor("codex").at(-1)?.windows[0]?.used_pct, 32, "la lecture complète remplace la notification");
  quotas.observeCodexRateLimits({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 1440, resetsAt: R7D }, secondary: null, planType: null } });
  quotas.observeCodexRateLimits({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: null, resetsAt: null }, secondary: { usedPercent: 2, windowDurationMins: 90 } } });
  quotas.observeCodexRateLimits({ rateLimits: { primary: null, secondary: null } });
  const merged = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.deepEqual(merged.windows.map((w) => [w.label, w.used_pct]), [["Semaine", 32], ["Session de 5 h", 5.3], ["1 j", 40], ["Fenêtre en cours", 1], ["90 min", 2]]);
  assert.equal(merged.plan, "pro", "un planType absent ne l'efface pas");
});

test("Codex : clé API, compte absent, refus → compte, jamais un chiffre inventé", async () => {
  process.env.CODEX_FAKE_MODE = "apikey";
  let codex = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.deepEqual([codex.mode, codex.source, codex.windows], ["cle_api", "compte", []]);
  for (const [mode, detail] of [["absent", "Codex n'est pas connecté sur le serveur."], ["error", "Lecture impossible pour le moment."]]) {
    quotas._resetQuotasForTest();
    process.env.CODEX_FAKE_MODE = mode;
    codex = provider((await quotas.getUsageQuotas()).providers, "codex");
    assert.deepEqual([codex.source, codex.windows, codex.detail], ["compte", [], detail]);
  }
  process.env.CODEX_CLI = join(TMP, "absent-binary");
  quotas._resetQuotasForTest();
  codex = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.deepEqual([codex.source, codex.detail], ["compte", "Lecture impossible pour le moment."]);
  process.env.CODEX_CLI = CODEX;
});

test("Codex : une reconnexion invalide le relevé, une réponse de l'ancienne connexion est jetée", async () => {
  const { advanceCodexAuthEpoch } = await import("../connectors/codex_auth_epoch.ts");
  quotas.observeCodexRateLimits({ rateLimits: { primary: { usedPercent: 88, windowDurationMins: 10080, resetsAt: R7D }, planType: "team" } });
  advanceCodexAuthEpoch();
  let codex = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.deepEqual([codex.plan, codex.windows[0]?.used_pct, launches()], ["pro", 32, 1], "relu après la reconnexion");
  quotas._resetQuotasForTest();
  const pending = quotas.getUsageQuotas();
  advanceCodexAuthEpoch();
  codex = provider((await pending).providers, "codex");
  assert.deepEqual([codex.source, codex.windows], ["compte", []], "réponse et notification de l'ancienne connexion jetées");
  codex = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.deepEqual([codex.source, launches()], ["releve", 3]);
});

test("Codex : la notification poussée pendant une cérémonie de connexion alimente aussi la jauge", async () => {
  let notify: ((method: string, params: unknown) => void) | undefined;
  const connection = new CodexConnection(() => {}, {
    open: (n) => { notify = n; return { request: async () => ({ account: null }), close: () => {} }; },
  });
  await connection.status("owner");
  notify?.("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: R7D }, planType: "plus" } });
  connection.close();
  notify?.("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 99, windowDurationMins: 10080, resetsAt: R7D }, planType: "team" } });
  const codex = provider((await quotas.getUsageQuotas()).providers, "codex");
  assert.deepEqual([codex.plan, codex.windows.map((w) => w.used_pct)], ["plus", [12]], "transport fermé : notification ignorée");
});

test("soldes DeepSeek et Moonshot : endpoint officiel, clé en en-tête seulement, sans redirection, cache", async () => {
  process.env.DEEPSEEK_API_KEY = SENTINEL;
  process.env.MOONSHOT_API_KEY = SENTINEL;
  respond = (url) => url === "https://api.deepseek.com/user/balance"
    ? json({ is_available: false, balance_infos: [{ currency: "CNY", total_balance: "110.00" }, { currency: "USD", total_balance: "15.50" }] })
    : json({ code: 0, data: { available_balance: 49.58894, voucher_balance: 46.58893, cash_balance: 3.00001 }, scode: "0x0", status: true });
  const body = await quotas.getUsageQuotas();
  const deepseek = provider(body.providers, "deepseek_api");
  assert.deepEqual([deepseek.mode, deepseek.source, deepseek.balance, deepseek.detail, deepseek.spent_today_usd],
    ["cle_api", "releve", { amount: 15.5, currency: "USD" }, "Solde insuffisant pour appeler l'API.", null]);
  const moonshot = provider(body.providers, "moonshot_api");
  assert.deepEqual([moonshot.name, moonshot.mode, moonshot.source, moonshot.balance, moonshot.spent_today_usd],
    ["Moonshot", "cle_api", "releve", { amount: 49.58894, currency: "USD" }, null]);
  const kimi = provider(body.providers, "kimi");
  assert.deepEqual([kimi.mode, kimi.source, kimi.balance], ["abonnement", "compte", undefined], "le CLI Kimi garde sa connexion Kimi Code");
  assert.deepEqual(calls.map((c) => c.url).sort(), ["https://api.deepseek.com/user/balance", "https://api.moonshot.ai/v1/users/me/balance"]);
  assert.ok(calls.every((c) => c.auth === `Bearer ${SENTINEL}` && c.redirect === "error"));
  await quotas.getUsageQuotas();
  assert.equal(calls.length, 2, "cache : aucun second appel dans les 5 min");
});

test("OpenRouter : solde de la clé partagé par DeepSeek et GLM, plafond mensuel ; sans plafond → inconnu", async (t) => {
  process.env.OPENROUTER_API_KEY = SENTINEL;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  respond = () => json({ data: { limit: 20, limit_remaining: 12.4, limit_reset: "monthly", usage: 7.6 } });
  let body = await quotas.getUsageQuotas();
  for (const id of ["deepseek_api", "glm_api"]) {
    const p = provider(body.providers, id);
    assert.deepEqual([p.source, p.balance, p.cap_month_usd], ["releve", { amount: 12.4, currency: "USD" }, 20]);
  }
  assert.equal(calls.length, 1, "une lecture pour les deux IA");
  respond = () => json({ data: { limit: null, limit_remaining: null, limit_reset: null, usage: 3 } });
  t.mock.timers.tick(5 * 60_000 + 1);
  body = await quotas.getUsageQuotas();
  const glm = provider(body.providers, "glm_api");
  assert.equal(calls.length, 2, "cache échu : relu");
  assert.deepEqual([glm.source, glm.balance, glm.spent_month_usd], ["inconnu", undefined, null]);
  assert.match(glm.detail ?? "", /sans plafond/);
  process.env.GLM_API_KEY = "cle-directe-sans-solde-public";
  assert.equal(provider((await quotas.getUsageQuotas()).providers, "glm_api").detail, undefined, "clé Z.ai directe : pas de solde public");
});

test("erreurs fournisseur → inconnu, message fixe, aucune trace de la clé (sorties, événements, journaux, base)", async (t) => {
  process.env.DEEPSEEK_API_KEY = SENTINEL;
  process.env.MOONSHOT_API_KEY = SENTINEL;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const written: string[] = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => { written.push(String(chunk)); return out(chunk, ...rest); }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: never[]) => { written.push(String(chunk)); return err(chunk, ...rest); }) as typeof process.stderr.write;
  const seen: string[] = [];
  try {
    const cases: Array<[(url: string) => Response | Promise<Response>, string]> = [
      [() => json({ error: `clé invalide ${SENTINEL}` }, 401), "Solde refusé par le fournisseur (HTTP 401)."],
      [() => { throw new Error(`ECONNRESET Bearer ${SENTINEL}`); }, "Fournisseur injoignable ou trop lent."],
      [() => new Response(`<html>${SENTINEL}</html>`, { status: 200 }), "Réponse du fournisseur illisible."],
      [() => json({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "beaucoup" }], data: { available_balance: "49" } }), "Réponse du fournisseur illisible."],
    ];
    for (const [handler, detail] of cases) {
      respond = handler;
      const body = await quotas.getUsageQuotas();
      seen.push(JSON.stringify(body));
      for (const id of ["deepseek_api", "moonshot_api"]) {
        const p = provider(body.providers, id);
        assert.deepEqual([p.balance, p.detail, p.source], [undefined, detail, "inconnu"]);
      }
      const before = calls.length;
      await quotas.getUsageQuotas();
      assert.equal(calls.length, before, "un échec n'est pas relu avant une minute");
      t.mock.timers.tick(60_001);
    }
  } finally {
    process.stdout.write = out as typeof process.stdout.write;
    process.stderr.write = err as typeof process.stderr.write;
  }
  seen.push(JSON.stringify(emitted), written.join(""));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  for (const { name } of tables) seen.push(JSON.stringify(db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()));
  const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }) : [])
    .map((f) => join(dir, f)).filter((f) => statSync(f).isFile());
  for (const f of [DB_PATH, `${DB_PATH}-wal`, ...files(process.env.BOBY_LOG_DIR ?? join(process.env.BOBY_DATA_ROOT ?? TMP, "logs"))]) {
    if (existsSync(f)) seen.push(readFileSync(f, "latin1"));
  }
  for (const text of seen) assert.equal(text.includes(SENTINEL), false);
});

test("route : 401 sans session, 200 en lecture seule avec le découpage exposé, plafond 0 → null", async () => {
  const app = Fastify();
  registerUsageRoutes(app, {
    isAuthed: (req) => req.headers.cookie === "session=ok",
    emit: (e) => { emitted.push(e); },
    quotaConnectors: () => CONNECTORS,
  });
  await app.ready();
  try {
    assert.equal((await app.inject({ method: "GET", url: "/api/usage/quotas" })).statusCode, 401);
    process.env.BOBY_DAILY_BUDGET_USD = "0";
    db.prepare("DELETE FROM agent_spend_hourly").run();
    db.prepare("INSERT INTO agent_spend_hourly (hour_utc, agent, usd) VALUES (?, 'gemini', 0.75)").run(new Date().toISOString().slice(0, 13));
    const res = await app.inject({ method: "GET", url: "/api/usage/quotas", headers: { cookie: "session=ok" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    const body = res.json();
    assert.deepEqual(Object.keys(body).sort(), ["limit_timezone", "month", "ok", "providers", "timezone", "today"]);
    assert.deepEqual([body.ok, body.timezone, body.limit_timezone, body.today.limit_usd], [true, "Europe/Paris", "UTC", null]);
    assert.deepEqual([body.today.spent_usd, body.month.spent_usd], [0.75, 0.75]);
    assert.equal(typeof body.today.limit_spent_usd, "number");
    assert.deepEqual(body.providers.map((p: ProviderQuota) => p.id), CONNECTORS.map((c) => c.id));
    const gemini = provider(body.providers, "gemini");
    assert.deepEqual([gemini.mode, gemini.source, gemini.spent_today_usd, gemini.spent_month_usd], ["abonnement", "compte", 0.75, 0.75]);
    const grok = provider(body.providers, "grok_api");
    assert.deepEqual([grok.source, grok.spent_today_usd, grok.read_at], ["inconnu", null, null]);
    const local = provider(body.providers, "boby-local");
    assert.deepEqual([local.mode, local.source, local.spent_today_usd, local.detail], ["locale", "compte", 0, "Gratuite, sans limite."]);
    assert.equal((await app.inject({ method: "POST", url: "/api/usage/quotas", headers: { cookie: "session=ok" } })).statusCode, 404);
  } finally {
    delete process.env.BOBY_DAILY_BUDGET_USD;
    await app.close();
  }
});

test("application réelle : route sous l'authentification globale, `quota.update` diffusé aux sockets", async () => {
  const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../app.ts");
  const { createAuthSession } = await import("../db.ts");
  const { stopRoutinesScheduler } = await import("../routines/scheduler.ts");
  const built = await buildApp({ port: 9957 });
  await built.app.ready();
  stopRoutinesScheduler();
  try {
    assert.equal((await built.app.inject({ method: "GET", url: "/api/usage/quotas" })).statusCode, 401);
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const res = await built.app.inject({ method: "GET", url: "/api/usage/quotas", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    assert.ok(res.json().providers.some((p: ProviderQuota) => p.id === "claude"));
    const frames: string[] = [];
    built.clients.add({ send: (data: string) => frames.push(data), ping: () => {} } as never);
    quotas.observeClaudeRateLimit({ type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", utilization: 0.42, resetsAt: R5H } });
    const event = frames.map((f) => JSON.parse(f) as ServerEvent).find((e) => e.type === "quota.update");
    assert.ok(event && event.type === "quota.update");
    assert.deepEqual([event.provider.id, event.provider.windows[0]?.used_pct], ["claude", 42]);
  } finally {
    stopRoutinesScheduler();
    await built.app.close();
  }
});

test("une réponse Codex réussie efface le quota saturé et diffuse la correction", async () => {
  await quotas.getUsageQuotas();
  quotas.observeCodexRateLimits({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: R5H } } });
  assert.ok(provider((await quotas.getUsageQuotas()).providers, "codex").windows.some((w) => w.used_pct === 100));
  const { getConnector, markConnectorInferenceSuccess } = await import("../connectors/registry.ts");
  markConnectorInferenceSuccess(getConnector("codex")!);
  assert.ok(provider((await quotas.getUsageQuotas()).providers, "codex").windows.every((w) => w.used_pct < 100));
  assert.ok(emitted.some((e) => e.type === "quota.update" && e.provider.id === "codex" && e.provider.windows.every((w) => w.used_pct < 100)));
});

test("une lecture Codex commencée avant le succès ne rétablit pas ses anciennes limites", async () => {
  const pending = quotas.getUsageQuotas();
  quotas.observeCodexReplySuccess();
  assert.deepEqual(provider((await pending).providers, "codex").windows, []);
  assert.ok(provider((await quotas.getUsageQuotas()).providers, "codex").windows.length > 0, "un nouveau relevé reste possible");
});
