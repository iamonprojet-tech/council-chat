// Taux du jour de la BCE, seule source admise : taux pour 1 EUR, relus au plus une fois par 24 h. La dernière lecture
// valide est gardée en base : après un échec ou un redémarrage, elle sert de repli, « dernier taux connu » avec sa date.
import { getSetting, setSetting } from "../db.ts";

export const ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
const TTL_MS = 24 * 3600_000;
/** Après un échec, pas de nouvel appel avant ce délai. */
const RETRY_MS = 10 * 60_000;
const HTTP_TIMEOUT_MS = 5_000;
/** Le flux pèse moins de 2 Ko ; au-delà de 16 Ko, la réponse est refusée. */
const MAX_BYTES = 16_384;
const KEY = "fx.ecb.last";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = new Set(Intl.supportedValuesOf("currency")); // taux admis : codes ISO 4217 (hors EUR), USD présent

/** Identifiant de connecteur (comme `ProviderQuota.id`, `daily_agent_calls.agent`) ou de média → nom, devise de facturation
 * (vérifiée le 15/10/2026). null : selon le compte (Google : compte Cloud Billing ; DeepSeek : CNY ou USD, ou OpenRouter). */
export const BILLING: Record<string, { label: string; currency: string | null }> = {
  claude: { label: "Anthropic", currency: "USD" },
  codex: { label: "OpenAI", currency: "USD" },
  gemini: { label: "Google", currency: null },
  kimi: { label: "Moonshot", currency: "USD" },
  moonshot_api: { label: "Moonshot", currency: "USD" },
  deepseek_api: { label: "DeepSeek", currency: null },
  grok_api: { label: "xAI", currency: "USD" },
  glm_api: { label: "Z.ai", currency: "USD" },
  openrouter: { label: "OpenRouter", currency: "USD" },
  fal: { label: "fal", currency: "USD" },
};

interface EcbReading { date: string; rates: Record<string, number>; read_at: string }
export type FxRatesReply =
  | { ok: true; base: "EUR"; source: "BCE"; date: string; rates: Record<string, number>; read_at: string; last_known: boolean }
  | { ok: false; error: string };

/** Erreur à message fixe : rien de la réponse distante n'est repris. */
class FxReadError extends Error {}

// Hors fetch injecté, aucun appel réseau sous NODE_ENV=test (tests, labo E2E).
const offlineInTest: typeof fetch = (input, init) =>
  process.env.NODE_ENV === "test" ? Promise.reject(new FxReadError("Réseau coupé en test.")) : fetch(input, init);
let fetcher: typeof fetch = offlineInTest;
let cache: EcbReading | null | undefined;
let lastAttempt = -Infinity;
let inflight: Promise<void> | null = null;

export function _setFxFetchForTest(f: typeof fetch | null): void {
  fetcher = f ?? offlineInTest;
  cache = undefined;
  lastAttempt = -Infinity;
  inflight = null;
}

/** Date `YYYY-MM-DD` qui existe au calendrier (`Date.parse` normaliserait le 31 février en mars). */
function realDate(d: string): boolean {
  const t = Date.parse(`${d}T00:00:00Z`);
  return DATE.test(d) && Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}

const validRates = (r: Record<string, number>): boolean =>
  typeof r.USD === "number" && Object.entries(r).every(([c, v]) => ISO.has(c) && c !== "EUR" && Number.isFinite(v) && v > 0);

/** Flux XML gesmes de la BCE : date `YYYY-MM-DD` et taux finis > 0 par code à trois lettres ; null sinon. */
export function parseEcbDaily(xml: string): { date: string; rates: Record<string, number> } | null {
  // Document complet seulement : un flux tronqué remplacerait 24 h durant le dernier relevé entier.
  // Commentaire ou CDATA : refusés ; seuls les taux du bloc daté (unique) comptent.
  if (xml.length > MAX_BYTES || /<!--|<!\[CDATA\[/.test(xml) || !/<\/gesmes:Envelope>\s*$/.test(xml)) return null;
  const blocks = [...xml.matchAll(/<Cube\s+time=['"]([^'"]*)['"]\s*>([\s\S]*?)<\/Cube>/g)];
  const [, date, body] = blocks.length === 1 ? blocks[0]! : [];
  if (!date || !realDate(date)) return null;
  const rates: Record<string, number> = {};
  for (const m of body!.matchAll(/<Cube\s+currency=['"]([^'"]*)['"]\s+rate=['"]([^'"]*)['"]\s*\/>/g)) {
    if (!/^\d+(\.\d+)?$/.test(m[2]!)) return null;
    rates[m[1]!] = Number(m[2]);
  }
  return validRates(rates) ? { date, rates } : null;
}

function stored(): EcbReading | null {
  try {
    const d = JSON.parse(getSetting(KEY) ?? "null") as EcbReading | null;
    if (d && typeof d.date === "string" && realDate(d.date) && typeof d.read_at === "string" && Number.isFinite(Date.parse(d.read_at))
      && d.rates && typeof d.rates === "object" && validRates(d.rates)) return { date: d.date, rates: d.rates, read_at: d.read_at };
  } catch { /* valeur corrompue : aucun repli */ }
  return null;
}

async function readEcb(): Promise<{ date: string; rates: Record<string, number> }> {
  let res: Response;
  try {
    res = await fetcher(ECB_DAILY_URL, { redirect: "error", signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch {
    throw new FxReadError("BCE injoignable ou trop lente.");
  }
  if (!res.ok || !res.body) {
    res.body?.cancel().catch(() => {});
    throw new FxReadError("Flux BCE refusé.");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new FxReadError("Flux BCE trop volumineux.");
    }
    chunks.push(value);
  }
  const parsed = parseEcbDaily(Buffer.concat(chunks).toString("utf8"));
  if (!parsed) throw new FxReadError("Flux BCE illisible.");
  return parsed;
}

const fresh = (r: EcbReading, now: number): boolean => now - Date.parse(r.read_at) < TTL_MS;

/** Taux BCE du cache (≤ 24 h), sinon relus ; en échec, le dernier taux connu ; sans aucun, une réponse explicite. */
export async function getFxRates(now = Date.now()): Promise<FxRatesReply> {
  if (cache === undefined) cache = stored();
  if (!(cache && fresh(cache, now)) && now - lastAttempt >= RETRY_MS) {
    lastAttempt = now;
    inflight ??= readEcb()
      .then((r) => {
        cache = { ...r, read_at: new Date(now).toISOString() };
        try { setSetting(KEY, JSON.stringify(cache)); } catch { /* base indisponible : taux gardés en mémoire */ }
      }, () => { /* repli sur le dernier taux connu */ })
      .finally(() => { inflight = null; });
  }
  if (inflight) await inflight;
  if (!cache) return { ok: false, error: "Aucun taux de change BCE disponible pour le moment." };
  return { ok: true, base: "EUR", source: "BCE", date: cache.date, rates: cache.rates, read_at: cache.read_at, last_known: !fresh(cache, now) };
}
