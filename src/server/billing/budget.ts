// Budget cap quotidien pour les calls agent (claude/codex).
//
// Avant chaque spawn :
//   1. `assertWithinBudget(estimatedUsd)` : throw BudgetExceededError si
//      le total du jour + estimatedUsd dépasserait BOBY_DAILY_BUDGET_USD.
//   2. (post-spawn) `recordAgentCall(agent, kind, estimatedUsd)` : upsert
//      dans daily_agent_calls pour le jour courant.
//
// Estimation conservative (overcount = safe) :
//   - claude pipeline : $0.05 (Sonnet 4.6, ~10K tokens in + 5K out)
//   - codex pipeline  : $0.10 (gpt-5, plus cher)
//   - claude council  : $0.03 (prompt court + verdict bref)
//   - codex council   : $0.05
//   - claude chat     : $0.01 (juste classifier ou réponse courte)
//
// L'estimate ne reflète pas le vrai usage — il sera affiné quand
// claude --output-format=json sera utilisé (issue future).
//
// Budget default : 5 USD/jour. Le réglage de l'écran (setting persistant) prime ;
// sans lui, BOBY_DAILY_BUDGET_USD ; sans les deux, 5.

import { db, getSetting, setSetting } from "../db.ts";

// 2.3 — reviewers de lignées disjointes (gemini=Google, kimi=Moonshot) en plus
// de claude (Anthropic) + codex (OpenAI). Tous en CLI ; les estimations restent
// conservatrices (le coût réel via CLI/Max est nul, mais on borne le budget).
export type AgentName = "claude" | "codex" | "gemini" | "kimi";
// Spec 007 — `agentic` : la boucle agentique enregistre son coût RÉEL estimé
// (3e argument de recordAgentCall) ; l'estimation a priori est donc 0.
export type CallKind = "pipeline" | "council" | "chat" | "agentic";

const DEFAULT_BUDGET_USD = 5;

// Grand livre horaire UTC de la même dépense, pour les jauges (usage/quotas.ts) :
// Paris ayant un décalage d'heures entières, une heure UTC tombe entière dans un
// jour et un mois de Paris. À la création, la dépense déjà comptée par jour UTC y
// est reprise à midi UTC, même date à Paris (seule celle de 22 h à minuit UTC
// d'avant la mise en service tombe la veille). OR IGNORE : deux démarrages
// simultanés ne la reprennent pas deux fois.
const hourlyCreated = db
  .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_spend_hourly'")
  .get() === undefined;
db.exec(`CREATE TABLE IF NOT EXISTS agent_spend_hourly (
  hour_utc TEXT NOT NULL, -- YYYY-MM-DDTHH (UTC)
  agent    TEXT NOT NULL,
  usd      REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (hour_utc, agent)
)`);
if (hourlyCreated) {
  db.exec(`INSERT OR IGNORE INTO agent_spend_hourly (hour_utc, agent, usd)
    SELECT day_key || 'T12', agent, SUM(estimated_usd) FROM daily_agent_calls GROUP BY day_key, agent`);
}

// Estimation par (agent, kind) — conservative (overcount = safe).
const ESTIMATES_USD: Record<AgentName, Record<CallKind, number>> = {
  claude: { pipeline: 0.05, council: 0.03, chat: 0.01, agentic: 0 },
  codex:  { pipeline: 0.10, council: 0.05, chat: 0.05, agentic: 0 },
  gemini: { pipeline: 0.04, council: 0.02, chat: 0.01, agentic: 0 },
  kimi:   { pipeline: 0.04, council: 0.02, chat: 0.01, agentic: 0 },
};

/** Lignée de facturation d'un modèle de driver agentique (inconnu → claude, le défaut Max). */
export function agentNameForModel(model: string): AgentName {
  const m = model.toLowerCase();
  if (/gpt|codex|\bo[1-9]\b|openai/.test(m)) return "codex";
  if (/gemini/.test(m)) return "gemini";
  if (/kimi|moonshot/.test(m)) return "kimi";
  return "claude";
}

const usd = (n: number): string => `${n.toFixed(2).replace(".", ",")} $`;

export class BudgetExceededError extends Error {
  readonly dailyTotalUsd: number;
  readonly budgetUsd: number;
  readonly wouldSpendUsd: number;

  constructor(dailyTotalUsd: number, budgetUsd: number, wouldSpendUsd: number) {
    super(
      `Budget quotidien dépassé : ${usd(dailyTotalUsd)} déjà comptés sur ${usd(budgetUsd)}, ` +
      `cette demande (${usd(wouldSpendUsd)}) dépasserait le plafond. Pour le relever : Réglages › Budget.`,
    );
    this.name = "BudgetExceededError";
    this.dailyTotalUsd = dailyTotalUsd;
    this.budgetUsd = budgetUsd;
    this.wouldSpendUsd = wouldSpendUsd;
  }
}

/**
 * Estimation du coût d'un call. Centralisé pour cohérence.
 */
export function estimateCallCostUsd(agent: AgentName, kind: CallKind): number {
  return ESTIMATES_USD[agent][kind];
}

const BUDGET_SETTING = "billing.daily_budget_usd";

/**
 * Budget quotidien en USD : réglage de l'écran, sinon env BOBY_DAILY_BUDGET_USD
 * (0 = cap désactivé), sinon 5 USD.
 */
export function getDailyBudgetUsd(): number {
  const saved = Number(getSetting(BUDGET_SETTING)); // absent → 0, illisible → NaN : ignorés
  if (saved > 0 && Number.isFinite(saved)) return saved;
  const raw = process.env.BOBY_DAILY_BUDGET_USD;
  if (!raw) return DEFAULT_BUDGET_USD;
  const parsed = parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_BUDGET_USD;
  return parsed;
}

/** Fixe le plafond quotidien (réglage persistant) ; refuse tout sauf un nombre > 0 et ≤ 100 000. */
export function setDailyBudgetUsd(usd: unknown): number | null {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0 || usd > 100_000) return null;
  setSetting(BUDGET_SETTING, String(usd));
  return usd;
}

/**
 * Somme des coûts estimés enregistrés aujourd'hui (UTC).
 */
export function getDailyCostUsd(dayKey = todayKey()): number {
  const row = db
    .prepare("SELECT COALESCE(SUM(estimated_usd), 0) AS total FROM daily_agent_calls WHERE day_key = ?")
    .get(dayKey) as { total: number };
  return row.total ?? 0;
}

/**
 * Détail par (agent, kind) du jour — pour `/budget` Telegram et debug.
 */
export interface DailyBudgetBreakdown {
  dayKey: string;
  totalUsd: number;
  budgetUsd: number;
  rows: Array<{ agent: AgentName; kind: CallKind; count: number; estimatedUsd: number }>;
}

export function getDailyBudgetBreakdown(dayKey = todayKey()): DailyBudgetBreakdown {
  const rows = db
    .prepare(
      "SELECT agent, kind, count, estimated_usd FROM daily_agent_calls WHERE day_key = ? ORDER BY agent, kind",
    )
    .all(dayKey) as Array<{ agent: AgentName; kind: CallKind; count: number; estimated_usd: number }>;
  const totalUsd = rows.reduce((acc, r) => acc + r.estimated_usd, 0);
  return {
    dayKey,
    totalUsd,
    budgetUsd: getDailyBudgetUsd(),
    rows: rows.map((r) => ({
      agent: r.agent,
      kind: r.kind,
      count: r.count,
      estimatedUsd: r.estimated_usd,
    })),
  };
}

/**
 * Throw BudgetExceededError si dépenser `estimatedUsd` aujourd'hui
 * ferait passer le total au-dessus du cap. À appeler AVANT chaque spawn.
 *
 * No-op si BOBY_DAILY_BUDGET_USD=0 (désactivation explicite).
 */
export function assertWithinBudget(estimatedUsd: number): void {
  const budgetUsd = getDailyBudgetUsd();
  if (budgetUsd === 0) return; // cap désactivé
  const dailyTotal = getDailyCostUsd();
  if (dailyTotal + estimatedUsd > budgetUsd) {
    throw new BudgetExceededError(dailyTotal, budgetUsd, estimatedUsd);
  }
}

/** Message de refus si le plafond du jour est déjà atteint (lancement d'une tâche autonome), sinon null. */
export function budgetRefusal(): string | null {
  try {
    assertWithinBudget(0);
    return null;
  } catch (e) {
    if (e instanceof BudgetExceededError) return e.message;
    throw e;
  }
}

/**
 * Enregistre un call agent. Upsert (incrémente count + estimatedUsd
 * pour la clé composite jour/agent/kind).
 */
export function recordAgentCall(
  agent: AgentName,
  kind: CallKind,
  estimatedUsd: number = estimateCallCostUsd(agent, kind),
): void {
  const dayKey = todayKey();
  db.prepare(
    `INSERT INTO daily_agent_calls (day_key, agent, kind, count, estimated_usd)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT (day_key, agent, kind) DO UPDATE SET
       count = count + 1,
       estimated_usd = estimated_usd + excluded.estimated_usd`,
  ).run(dayKey, agent, kind, estimatedUsd);
  addHourlySpend(agent, estimatedUsd);
}

/**
 * Spec 008 — coût RÉEL d'un call CLI (`total_cost_usd` du `result` stream-json).
 * `usd` est le montant à AJOUTER au jour : le coût réel, ou le delta
 * (réel − estimation) quand `alreadyCounted` dit qu'un `recordAgentCall`
 * forfaitaire a déjà compté ce call — `count` n'est alors pas doublé.
 * `estimatedAt` (début du run) : heure de cette estimation, où le grand livre
 * horaire range la correction.
 */
export function recordAgentCallCost(
  agent: AgentName,
  kind: CallKind,
  usd: number,
  alreadyCounted: boolean,
  estimatedAt?: string,
): void {
  if (!Number.isFinite(usd)) return;
  const countInc = alreadyCounted ? 0 : 1;
  db.prepare(
    `INSERT INTO daily_agent_calls (day_key, agent, kind, count, estimated_usd)
     VALUES (?, ?, ?, ?, MAX(0, ?))
     ON CONFLICT (day_key, agent, kind) DO UPDATE SET
       count = count + ?,
       estimated_usd = MAX(0, estimated_usd + ?)`,
  ).run(todayKey(), agent, kind, countInc, usd, countInc, usd);
  addHourlySpend(agent, usd, alreadyCounted ? estimatedAt : undefined);
}

/** Lignes du grand livre horaire depuis `fromHour` (`YYYY-MM-DDTHH`, UTC). */
export function getHourlySpendSince(fromHour: string): Array<{ hour_utc: string; agent: string; usd: number }> {
  return db
    .prepare("SELECT hour_utc, agent, usd FROM agent_spend_hourly WHERE hour_utc >= ?")
    .all(fromHour) as Array<{ hour_utc: string; agent: string; usd: number }>;
}

// --- Helpers --------------------------------------------------------------

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * `at` : heure de l'estimation que corrige `usd`, pour qu'un appel qui franchit
 * une heure, minuit ou un mois ne déplace pas sa dépense. Même borne que le jour.
 */
function addHourlySpend(agent: AgentName, usd: number, at?: string): void {
  const t = at === undefined ? Number.NaN : Date.parse(at);
  db.prepare(
    `INSERT INTO agent_spend_hourly (hour_utc, agent, usd) VALUES (?, ?, MAX(0, ?))
     ON CONFLICT (hour_utc, agent) DO UPDATE SET usd = MAX(0, usd + ?)`,
  ).run(new Date(Number.isFinite(t) ? t : Date.now()).toISOString().slice(0, 13), agent, usd, usd);
}
