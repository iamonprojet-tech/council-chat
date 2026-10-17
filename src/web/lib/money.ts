// Devise d'affichage (décision n° 8) : montant gardé dans sa devise, affiché dans la devise choisie au taux BCE
// daté (`GET /api/fx/rates`, taux pour 1 EUR), « estimation », origine « facturé 2,84 $ par Anthropic ».

/** Espace insécable (entre un nombre et son unité). */
export const NBSP = "\u00A0";
/** Espace fine insécable (séparateur de milliers). */
export const NNBSP = "\u202F";

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** « 2,84 € », « 1 410,00 $ », « −2,00 CHF » (arrondi au centime) ; un positif ne s'affiche jamais « 0,00 ». */
export function formatMoney(amount: number, currency: string, precision: 2 | 4 = 2): string {
  const unit = SYMBOL[currency] ?? currency;
  const step = 10 ** -precision;
  if (amount > 0 && amount < step / 2) return `moins de ${step.toFixed(precision).replace(".", ",")}${NBSP}${unit}`;
  const [int, dec] = Math.abs(amount).toFixed(precision).split(".");
  const sign = amount <= -step / 2 ? "−" : "";
  return `${sign}${int!.replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP)},${dec}${NBSP}${unit}`;
}

export interface FxRates { date: string; rates: Record<string, number>; last_known: boolean }
/** Fournisseur → nom affiché et devise de facturation (null : selon le compte, inconnue). */
export type Billing = Record<string, { label: string; currency: string | null }>;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO = new Set(Intl.supportedValuesOf("currency"));

/** Réponse de `/api/fx/rates` validée : taux (null sans taux) et devises de facturation. */
export function parseFxReply(raw: unknown): { fx: FxRates | null; billing: Billing } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const billing: Billing = {};
  for (const [k, v] of Object.entries((r.billing && typeof r.billing === "object" ? r.billing : {}) as Record<string, unknown>)) {
    const b = v as { label?: unknown; currency?: unknown } | null;
    if (b && typeof b.label === "string" && (b.currency === null || (typeof b.currency === "string" && ISO.has(b.currency)))) {
      billing[k] = { label: b.label, currency: b.currency };
    }
  }
  const t = typeof r.date === "string" ? Date.parse(`${r.date}T00:00:00Z`) : NaN;
  const dateOk = typeof r.date === "string" && DATE.test(r.date) && Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === r.date;
  if (r.ok !== true || r.base !== "EUR" || r.source !== "BCE" || !dateOk || typeof r.last_known !== "boolean" || !r.rates || typeof r.rates !== "object") {
    return { fx: null, billing };
  }
  const rates: Record<string, number> = {};
  for (const [c, v] of Object.entries(r.rates)) {
    if (ISO.has(c) && c !== "EUR" && typeof v === "number" && Number.isFinite(v) && v > 0) rates[c] = v;
  }
  return { fx: rates.USD ? { date: r.date as string, rates, last_known: r.last_known } : null, billing };
}

/** Devises proposées : EUR, USD et celles du flux BCE, plus le choix enregistré. */
export function currencyOptions(fx: FxRates | null, chosen: string | null): string[] {
  const codes = new Set(["EUR", "USD", ...(fx ? Object.keys(fx.rates) : [])]);
  if (chosen) codes.add(chosen);
  return [...codes].sort();
}

const DAY = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** « taux BCE du 14 oct. 2026 », suivi de « (dernier taux connu) » en repli. */
export function fxNote(fx: FxRates): string {
  return `taux BCE du ${DAY.format(new Date(`${fx.date}T00:00:00Z`))}${fx.last_known ? " (dernier taux connu)" : ""}`;
}

/** Conversion par l'euro (montant / taux source × taux cible) ; null si même devise ou taux absent. */
export function convert(amount: number, from: string, to: string, fx: FxRates | null): number | null {
  if (from === to || !fx) return null;
  const rate = (c: string): number | undefined => (c === "EUR" ? 1 : fx.rates[c]);
  const a = rate(from);
  const b = rate(to);
  return a && b ? (amount / a) * b : null;
}

/**
 * text : dans la devise choisie si converti ; estimate : converti, à marquer « estimation » ;
 * origin : « facturé 2,84 $ par Anthropic » (ou « montant d'origine 2,84 $ » si le fournisseur ne
 * facture pas sûrement dans cette devise) ; rate : « taux BCE du 14 oct. 2026 » ; unconverted : aucun taux.
 */
export interface Shown { text: string; estimate: boolean; origin: string | null; rate: string | null; unconverted: boolean }

/** Montant `amount` connu en `from`, affiché en `to` ; `provider` : entrée de `Billing`. */
export function showMoney(amount: number, from: string, to: string, fx: FxRates | null, provider?: Billing[string], precision: 2 | 4 = 2): Shown {
  const plain = formatMoney(amount, from, precision);
  const billed = provider && provider.currency === from ? `facturé ${plain} par ${provider.label}` : null;
  const value = convert(amount, from, to, fx);
  if (value === null) return { text: plain, estimate: false, origin: billed, rate: null, unconverted: from !== to };
  return { text: formatMoney(value, to, precision), estimate: true, origin: billed ?? `montant d'origine ${plain}`, rate: fxNote(fx!), unconverted: false };
}

/** Info-bulle ou ligne de détail : « estimation · facturé 2,84 $ par Anthropic · taux BCE du 14 oct. 2026 ». */
export function moneyDetail(s: Shown): string {
  return [s.estimate ? "estimation" : null, s.origin, s.rate, s.unconverted ? "devise d'origine, aucun taux BCE" : null]
    .filter(Boolean).join(" · ");
}
