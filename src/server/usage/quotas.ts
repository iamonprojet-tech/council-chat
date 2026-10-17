// Jauges « Crédits et abonnements » de l'accueil : ce qu'il reste à chaque IA
// connectée (étude docs/briefs/JAUGE_ABONNEMENTS_2026-10-13.md, §3). Sources
// officielles ou déjà produites par nos propres appels, jamais un jeton OAuth de
// CLI lu ni intercepté (§2) :
//   - Claude (abonnement) : `rate_limit_event` du flux stream-json que
//     claude-cli.ts lit déjà, passif ;
//   - Codex (compte ChatGPT) : `account/read` puis `account/rateLimits/read` de
//     l'app-server, et `account/rateLimits/updated` quand il passe ;
//   - soldes DeepSeek, OpenRouter (IA qui passent par lui) et Moonshot (ligne à
//     part) : seulement si la clé est configurée, à la demande, cache 5 min
//     (1 min après un échec), délai court.
// Le reste : dépense comptée par boby (`compte`) ou `inconnu`, jamais un chiffre
// inventé. Rien du fournisseur n'est recopié tel quel : des nombres validés et
// des messages fixes, aucune clé dans une erreur.
import { getDailyBudgetUsd, getDailyCostUsd, getHourlySpendSince } from "../billing/budget.ts";
import { jsonObject, openCodexAccountRpc } from "../connectors/codex_account_rpc.ts";
import { codexConnectionGeneration } from "../connectors/codex_auth_epoch.ts";
import type { ServerEvent } from "../protocol.ts";

export type QuotaMode = "abonnement" | "cle_api" | "locale";
export interface QuotaWindow { label: string; used_pct: number; resets_at: string | null }
export interface ProviderQuota {
  id: string;
  name: string;
  mode: QuotaMode;
  plan?: string;
  windows: QuotaWindow[];
  balance?: { amount: number; currency: string };
  /** Dépense comptée par boby, jour et mois de Paris ; null : boby ne la compte pas. */
  spent_today_usd: number | null;
  spent_month_usd: number | null;
  cap_month_usd?: number;
  source: "releve" | "compte" | "inconnu";
  read_at: string | null;
  detail?: string;
}
export interface UsageQuotas {
  ok: true;
  providers: ProviderQuota[];
  /** Jour de Paris. Le plafond (null : aucun) borne le jour UTC, dont la dépense est `limit_spent_usd`. */
  today: { spent_usd: number; limit_usd: number | null; limit_spent_usd: number };
  /** Mois de Paris ; `budget_usd` absent tant que boby n'a pas de budget mensuel. */
  month: { spent_usd: number; budget_usd?: number };
  timezone: "Europe/Paris";
  limit_timezone: "UTC";
}
/** Ce que les jauges lisent d'un connecteur du registre. */
export interface QuotaConnector { id: string; displayName: string; kind: string }

type SourceKey = "claude" | "codex" | "deepseek" | "moonshot" | "openrouter";
type ActiveKey = Exclude<SourceKey, "claude">;
interface Reading {
  ok: boolean;
  read_at: string;
  mode?: QuotaMode;
  plan?: string;
  windows: QuotaWindow[];
  balance?: { amount: number; currency: string };
  cap_month_usd?: number;
  detail?: string;
  /** Génération de connexion Codex du relevé. */
  gen?: string;
}
type Fetched = Omit<Reading, "ok" | "read_at" | "gen">;

const TTL_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const HTTP_TIMEOUT_MS = 5_000;
const CODEX_TIMEOUT_MS = 8_000;
/** Familles du budget (`daily_agent_calls`) : la dépense que boby compte. */
const COUNTED = new Set(["claude", "codex", "gemini", "kimi"]);
const PARIS_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
const UNREADABLE = "Réponse du fournisseur illisible.";

/** Seule erreur dont le message, toujours fixe, peut atteindre `detail`. */
class QuotaReadError extends Error {}

const readings = new Map<SourceKey, Reading>();
const inflight = new Map<string, Promise<void>>();
let codexSuccessRevision = 0;
let emit: ((e: ServerEvent) => void) | null = null;
let connectors: () => QuotaConnector[] = () => [];

export function configureQuotas(o: { emit: ((e: ServerEvent) => void) | null; connectors: () => QuotaConnector[] }): void {
  emit = o.emit;
  connectors = o.connectors;
}

export function _resetQuotasForTest(): void {
  readings.clear();
  inflight.clear();
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number): number => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;
const epoch = (v: unknown): string | null => {
  const s = num(v);
  return s !== null && s > 0 && s < 1e11 ? new Date(s * 1000).toISOString() : null;
};
const slug = (v: unknown): string | undefined => (typeof v === "string" && /^[a-z0-9_]{1,40}$/.test(v) ? v : undefined);

function sourceOf(id: string): SourceKey | null {
  const env = process.env;
  if (id === "claude" || id === "codex") return id;
  if (id === MOONSHOT.id) return env.MOONSHOT_API_KEY ? "moonshot" : null;
  if (id === "deepseek_api") return env.DEEPSEEK_API_KEY ? "deepseek" : env.OPENROUTER_API_KEY ? "openrouter" : null;
  if (id === "glm_api") return !env.GLM_API_KEY && !env.ZAI_API_KEY && env.OPENROUTER_API_KEY ? "openrouter" : null;
  return null;
}

function defaultMode(c: QuotaConnector): QuotaMode {
  if (c.id === "boby-local") return "locale";
  return c.kind === "cli" ? "abonnement" : "cle_api";
}

// Le CLI Kimi garde sa connexion Kimi Code : le solde d'une clé Moonshot ne lui
// est pas attribué, il a sa propre ligne quand la clé est configurée.
const MOONSHOT: QuotaConnector = { id: "moonshot_api", displayName: "Moonshot", kind: "http" };
const entries = (): QuotaConnector[] => (process.env.MOONSHOT_API_KEY ? [...connectors(), MOONSHOT] : connectors());

/** Un relevé Codex vaut pour une connexion : reconnexion ou autre compte l'invalident. */
const generationOf = (key: SourceKey): string | undefined => (key === "codex" ? codexConnectionGeneration() : undefined);

function current(key: SourceKey): Reading | undefined {
  const r = readings.get(key);
  return r && r.gen === generationOf(key) ? r : undefined;
}

const stateOf = (r: Reading | undefined): string =>
  JSON.stringify(r && [r.ok, r.mode, r.plan, r.windows, r.balance, r.cap_month_usd, r.detail]);

/** Range un relevé et diffuse `quota.update` aux IA qu'il alimente, s'il a changé. */
function store(key: SourceKey, next: Reading): void {
  const changed = stateOf(readings.get(key)) !== stateOf(next);
  readings.set(key, next);
  if (!changed || !emit) return;
  const now = Date.now();
  const spend = parisSpend(now);
  for (const c of entries()) {
    if (sourceOf(c.id) === key) emit({ type: "quota.update", provider: buildProvider(c, now, spend) });
  }
}

/** Mise à jour partielle (événement poussé) : les fenêtres reçues remplacent les leurs. */
function merge(key: "claude" | "codex", windows: QuotaWindow[], plan?: string): void {
  const base = current(key);
  const kept = base?.ok ? base : undefined;
  const byLabel = new Map((kept?.windows ?? []).map((w) => [w.label, w]));
  for (const w of windows) byLabel.set(w.label, w);
  store(key, {
    ...kept, ok: true, read_at: new Date().toISOString(), windows: [...byLabel.values()],
    plan: plan ?? kept?.plan, gen: generationOf(key),
  });
}

const CLAUDE_LABELS: Record<string, string> = { five_hour: "Session de 5 h", seven_day: "Semaine" };

/** `rate_limit_event` : `unifiedWindows` (5 h, 7 j) si présent, sinon la fenêtre documentée. */
export function observeClaudeRateLimit(ev: unknown): void {
  const info = obj(obj(ev)?.rate_limit_info);
  if (!info) return;
  const found: QuotaWindow[] = [];
  const add = (type: string, w: Record<string, unknown> | null): void => {
    const used = num(w?.utilization);
    if (used === null || !slug(type)) return;
    const label = CLAUDE_LABELS[type] ?? (type.startsWith("seven_day_") ? `Semaine (${type.slice(10)})` : type);
    found.push({ label, used_pct: pct(used * 100), resets_at: epoch(w?.resetsAt) });
  };
  const unified = obj(info.unifiedWindows);
  if (unified) for (const [type, w] of Object.entries(unified)) add(type, obj(w));
  else if (typeof info.rateLimitType === "string") add(info.rateLimitType, info);
  if (found.length > 0) merge("claude", found);
}

const CODEX_LABELS: Record<number, string> = { 300: "Session de 5 h", 10080: "Semaine" };

function codexWindows(snapshot: Record<string, unknown> | null): QuotaWindow[] {
  return [snapshot?.primary, snapshot?.secondary].flatMap((raw) => {
    const w = obj(raw);
    const used = num(w?.usedPercent);
    if (!w || used === null) return [];
    const mins = num(w.windowDurationMins);
    const label = mins === null ? "Fenêtre en cours"
      : CODEX_LABELS[mins] ?? (mins % 1440 === 0 ? `${mins / 1440} j` : mins % 60 === 0 ? `${mins / 60} h` : `${mins} min`);
    return [{ label, used_pct: pct(used), resets_at: epoch(w.resetsAt) }];
  });
}

/** Notification `account/rateLimits/updated` de l'app-server Codex (partielle, fusionnée). */
export function observeCodexRateLimits(params: unknown): void {
  const snapshot = obj(obj(params)?.rateLimits);
  const windows = codexWindows(snapshot);
  if (windows.length > 0) merge("codex", windows, slug(snapshot?.planType));
}

/** Un succès réel contredit une fenêtre saturée, sans inventer un nouveau solde. */
export function observeCodexReplySuccess(): void {
  codexSuccessRevision += 1;
  const previous = current("codex");
  if (!previous?.windows.some((w) => w.used_pct >= 100)) return;
  store("codex", { ...previous, windows: previous.windows.filter((w) => w.used_pct < 100),
    detail: "Réponse Codex réussie : ancienne limite invalidée, prochain relevé à confirmer." });
}

async function readCodex(): Promise<Fetched> {
  const gen = codexConnectionGeneration();
  const revision = codexSuccessRevision;
  const rpc = openCodexAccountRpc((method, params) => {
    if (method === "account/rateLimits/updated" && codexConnectionGeneration() === gen && revision === codexSuccessRevision) observeCodexRateLimits(params);
  }, { timeoutMs: CODEX_TIMEOUT_MS });
  const deadline = setTimeout(() => rpc.close(), CODEX_TIMEOUT_MS);
  try {
    const account = obj(jsonObject(await rpc.request("account/read", { refreshToken: false })).account);
    if (!account) throw new QuotaReadError("Codex n'est pas connecté sur le serveur.");
    if (account.type !== "chatgpt") return { mode: "cle_api", windows: [] };
    const limits = jsonObject(await rpc.request("account/rateLimits/read", {}));
    const snapshot = obj(limits.rateLimits);
    const resets = num(obj(limits.rateLimitResetCredits)?.availableCount);
    return {
      mode: "abonnement",
      plan: slug(snapshot?.planType) ?? slug(account.planType),
      windows: codexWindows(snapshot),
      detail: resets ? `Remises à zéro gratuites disponibles : ${resets}.` : undefined,
    };
  } finally {
    clearTimeout(deadline);
    rpc.close();
  }
}

async function getJson(url: string, key: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new QuotaReadError("Fournisseur injoignable ou trop lent.");
  }
  if (!res.ok) {
    res.body?.cancel().catch(() => {});
    throw new QuotaReadError(`Solde refusé par le fournisseur (HTTP ${res.status}).`);
  }
  try {
    return jsonObject(await res.json());
  } catch {
    throw new QuotaReadError(UNREADABLE);
  }
}

const READERS: Record<ActiveKey, () => Promise<Fetched>> = {
  codex: readCodex,
  async deepseek() {
    const body = await getJson("https://api.deepseek.com/user/balance", process.env.DEEPSEEK_API_KEY ?? "");
    const infos = (Array.isArray(body.balance_infos) ? body.balance_infos : []).map(obj);
    const info = infos.find((i) => i?.currency === "USD") ?? infos[0];
    const total = info?.total_balance;
    if (typeof info?.currency !== "string" || !/^[A-Z]{3}$/.test(info.currency) ||
        typeof total !== "string" || !/^-?\d+(\.\d+)?$/.test(total)) throw new QuotaReadError(UNREADABLE);
    return {
      windows: [],
      balance: { amount: Number(total), currency: info.currency },
      detail: body.is_available === false ? "Solde insuffisant pour appeler l'API." : undefined,
    };
  },
  async moonshot() {
    const body = await getJson("https://api.moonshot.ai/v1/users/me/balance", process.env.MOONSHOT_API_KEY ?? "");
    const amount = num(obj(body.data)?.available_balance);
    if (amount === null) throw new QuotaReadError(UNREADABLE);
    return { windows: [], balance: { amount, currency: "USD" } };
  },
  async openrouter() {
    const data = obj((await getJson("https://openrouter.ai/api/v1/key", process.env.OPENROUTER_API_KEY ?? "")).data);
    if (!data) throw new QuotaReadError(UNREADABLE);
    const remaining = num(data.limit_remaining);
    const limit = num(data.limit);
    if (remaining === null) return { windows: [], detail: "Clé OpenRouter sans plafond : le solde du compte demande une clé de gestion." };
    return {
      windows: [],
      balance: { amount: remaining, currency: "USD" },
      cap_month_usd: data.limit_reset === "monthly" && limit !== null ? limit : undefined,
      detail: "Solde de la clé OpenRouter, partagé par les IA qui passent par elle.",
    };
  },
};

function refresh(key: ActiveKey): Promise<void> {
  const gen = generationOf(key);
  const revision = codexSuccessRevision;
  const last = current(key);
  if (last && Date.now() - Date.parse(last.read_at) < (last.ok ? TTL_MS : RETRY_MS)) return Promise.resolve();
  const slot = `${key}:${gen ?? ""}`;
  let pending = inflight.get(slot);
  if (!pending) {
    // Une réponse arrivée après un changement de connexion Codex est jetée.
    const keep = (r: Reading): void => { if (generationOf(key) === gen && (key !== "codex" || revision === codexSuccessRevision)) store(key, r); };
    pending = READERS[key]()
      .then(
        (fetched) => keep({ ...fetched, ok: true, read_at: new Date().toISOString(), gen }),
        (err: unknown) => keep({
          ok: false,
          read_at: new Date().toISOString(),
          windows: [],
          detail: err instanceof QuotaReadError ? err.message : "Lecture impossible pour le moment.",
          gen,
        }),
      )
      .finally(() => inflight.delete(slot));
    inflight.set(slot, pending);
  }
  return pending;
}

/** Dépense comptée par famille au jour et au mois de Paris de `now` (grand livre horaire UTC). */
export function parisSpend(now: number): { today: Record<string, number>; month: Record<string, number> } {
  const day = PARIS_DAY.format(now);
  const month = day.slice(0, 7);
  // Le mois de Paris commence la veille au soir en UTC : un jour de marge suffit.
  const from = new Date(Date.parse(`${month}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 13);
  const out = { today: {} as Record<string, number>, month: {} as Record<string, number> };
  for (const row of getHourlySpendSince(from)) {
    const d = PARIS_DAY.format(Date.parse(`${row.hour_utc}:00:00Z`));
    if (!d.startsWith(month)) continue;
    out.month[row.agent] = (out.month[row.agent] ?? 0) + row.usd;
    if (d === day) out.today[row.agent] = (out.today[row.agent] ?? 0) + row.usd;
  }
  return out;
}

function buildProvider(c: QuotaConnector, now: number, spend: ReturnType<typeof parisSpend>): ProviderQuota {
  const key = sourceOf(c.id);
  const r = key ? current(key) : undefined;
  const good = r?.ok && (key !== "codex" || now - Date.parse(r.read_at) < TTL_MS) ? r : undefined;
  // Une fenêtre passée sa remise à zéro ne dit plus rien de juste : retirée.
  const windows = (good?.windows ?? []).filter((w) => w.resets_at === null || Date.parse(w.resets_at) > now);
  const local = c.id === "boby-local";
  const counted = COUNTED.has(c.id);
  const source = windows.length > 0 || good?.balance ? "releve" : counted || local ? "compte" : "inconnu";
  return {
    id: c.id,
    name: c.displayName,
    mode: good?.mode ?? defaultMode(c),
    plan: good?.plan,
    windows,
    balance: good?.balance,
    spent_today_usd: local ? 0 : counted ? spend.today[c.id] ?? 0 : null,
    spent_month_usd: local ? 0 : counted ? spend.month[c.id] ?? 0 : null,
    cap_month_usd: good?.cap_month_usd,
    source,
    read_at: source === "releve" ? good!.read_at : source === "compte" ? new Date(now).toISOString() : r?.read_at ?? null,
    detail: local ? "Gratuite, sans limite." : r?.detail,
  };
}

/** État de toutes les IA connectées ; relit d'abord les sources actives périmées. */
export async function getUsageQuotas(): Promise<UsageQuotas> {
  const list = entries();
  const keys = new Set(list.map((c) => sourceOf(c.id)).filter((k): k is ActiveKey => k !== null && k !== "claude"));
  await Promise.all([...keys].map((k) => refresh(k)));
  const now = Date.now();
  const spend = parisSpend(now);
  const sum = (m: Record<string, number>): number => Object.values(m).reduce((a, b) => a + b, 0);
  const cap = getDailyBudgetUsd();
  return {
    ok: true,
    providers: list.map((c) => buildProvider(c, now, spend)),
    today: { spent_usd: sum(spend.today), limit_usd: cap > 0 ? cap : null, limit_spent_usd: getDailyCostUsd() },
    month: { spent_usd: sum(spend.month) },
    timezone: "Europe/Paris",
    limit_timezone: "UTC",
  };
}
