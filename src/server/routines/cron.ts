// Routines (spec 002) — expression cron 5 champs + prochaine occurrence dans un
// fuseau IANA. Pas de dépendance : `Intl.DateTimeFormat` donne l'heure murale.
//
// Champs : minute heure jour-du-mois mois jour-de-semaine. Syntaxe : `*`,
// nombre, plage `a-b`, liste `a,b`, pas `/n` (sur `*` ou une plage). Jour de
// semaine 0-7 (0 et 7 = dimanche). Sémantique Vixie : si jour-du-mois ET
// jour-de-semaine sont restreints, l'un OU l'autre suffit.

export class CronError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronError";
  }
}

export interface CronSpec {
  readonly minute: ReadonlySet<number>;
  readonly hour: ReadonlySet<number>;
  readonly dom: ReadonlySet<number>;
  readonly month: ReadonlySet<number>;
  readonly dow: ReadonlySet<number>;
  /** `*` sur le jour du mois (pilote la sémantique OU avec le jour de semaine). */
  readonly domAny: boolean;
  readonly dowAny: boolean;
}

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "heure", min: 0, max: 23 },
  { name: "jour du mois", min: 1, max: 31 },
  { name: "mois", min: 1, max: 12 },
  { name: "jour de semaine", min: 0, max: 7 },
] as const;

/** Garde-fou de `nextRun` : au-delà, l'expression ne tombe sur aucune date utile. */
const MAX_STEPS = 400 * 24 + 60;

function parseInt10(raw: string, field: (typeof FIELDS)[number]): number {
  if (!/^\d{1,2}$/.test(raw)) throw new CronError(`${field.name} : « ${raw} » n'est pas un entier`);
  const n = Number(raw);
  if (n < field.min || n > field.max) {
    throw new CronError(`${field.name} : ${n} hors de [${field.min}-${field.max}]`);
  }
  return n;
}

function parseField(token: string, field: (typeof FIELDS)[number]): Set<number> {
  const out = new Set<number>();
  if (token.length === 0) throw new CronError(`${field.name} : champ vide`);
  for (const item of token.split(",")) {
    const [base, stepRaw, extra] = item.split("/");
    if (extra !== undefined) throw new CronError(`${field.name} : « ${item} » a deux pas`);
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d{1,2}$/.test(stepRaw) || Number(stepRaw) < 1) {
        throw new CronError(`${field.name} : pas « ${stepRaw} » invalide`);
      }
      step = Number(stepRaw);
    }
    let lo: number;
    let hi: number;
    if (base === "*") {
      lo = field.min;
      hi = field.max;
    } else if (base.includes("-")) {
      const [a, b, more] = base.split("-");
      if (more !== undefined || a === undefined || b === undefined) {
        throw new CronError(`${field.name} : plage « ${base} » invalide`);
      }
      lo = parseInt10(a, field);
      hi = parseInt10(b, field);
      if (lo > hi) throw new CronError(`${field.name} : plage « ${base} » inversée`);
    } else {
      lo = parseInt10(base, field);
      hi = stepRaw !== undefined ? field.max : lo;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): CronSpec {
  const tokens = expr.trim().split(/\s+/);
  if (tokens.length !== 5) {
    throw new CronError(`5 champs attendus (minute heure jour mois jour-semaine), ${tokens.length} reçus`);
  }
  const [minute, hour, dom, month, dowRaw] = tokens.map((t, i) => parseField(t, FIELDS[i]));
  // 7 = dimanche, normalisé en 0.
  const dow = new Set<number>([...dowRaw].map((d) => (d === 7 ? 0 : d)));
  return {
    minute,
    hour,
    dom,
    month,
    dow,
    // Vixie : un champ qui COMMENCE par `*` (y compris `*/n`) garde le statut de
    // joker pour la règle OU entre jour du mois et jour de semaine.
    domAny: tokens[2].startsWith("*"),
    dowAny: tokens[4].startsWith("*"),
  };
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface ZonedParts {
  minute: number;
  hour: number;
  dom: number;
  month: number;
  dow: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      minute: "2-digit",
      hour: "2-digit",
      day: "2-digit",
      month: "2-digit",
      weekday: "short",
    });
    formatters.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Heure murale de `date` dans `tz`. */
export function zonedParts(date: Date, tz: string): ZonedParts {
  const parts: Record<string, string> = {};
  for (const p of formatterFor(tz).formatToParts(date)) parts[p.type] = p.value;
  return {
    minute: Number(parts.minute),
    hour: Number(parts.hour),
    dom: Number(parts.day),
    month: Number(parts.month),
    dow: WEEKDAYS[parts.weekday ?? ""] ?? 0,
  };
}

function dayMatches(spec: CronSpec, p: ZonedParts): boolean {
  if (!spec.month.has(p.month)) return false;
  const domOk = spec.dom.has(p.dom);
  const dowOk = spec.dow.has(p.dow);
  // Vixie : le drapeau « commence par * » ne dispense JAMAIS de vérifier l'ensemble
  // (`*/2` ne couvre que les jours impairs). Il choisit seulement la combinaison :
  // au moins un joker → les deux contraintes s'appliquent (ET) ; deux champs
  // restreints → l'un OU l'autre suffit (finding Codex, 13 octobre).
  if (spec.domAny || spec.dowAny) return domOk && dowOk;
  return domOk || dowOk;
}

export function cronMatches(spec: CronSpec, date: Date, tz: string): boolean {
  const p = zonedParts(date, tz);
  return dayMatches(spec, p) && spec.hour.has(p.hour) && spec.minute.has(p.minute);
}

const MINUTE_MS = 60_000;

/**
 * Première occurrence strictement après `from`, ou `null` si aucune dans
 * ~400 jours (ex. `0 0 31 2 *`). Avance minute par minute, mais saute au
 * début de l'heure ou du jour suivant dès qu'un champ ne colle pas : une
 * expression quotidienne se résout en quelques dizaines d'itérations.
 */
/**
 * Minuit (heure murale) du jour civil suivant. Un jour de changement d'heure
 * dure 23 h ou 25 h : le saut « 24 h moins l'heure écoulée » atterrit alors à
 * 01:00 du surlendemain ou à 23:00 du même jour ; on recale sur 00:00 exact
 * pour ne jamais sauter un jour admissible (finding Codex P2, 25 octobre 2026).
 */
function startOfNextDay(t: number, tz: string): number {
  const p = zonedParts(new Date(t), tz);
  let n = t + (24 * 60 - (p.hour * 60 + p.minute)) * MINUTE_MS;
  for (let i = 0; i < 4; i++) {
    const q = zonedParts(new Date(n), tz);
    const elapsed = q.hour * 60 + q.minute;
    if (elapsed === 0) break;
    n += (elapsed < 12 * 60 ? -elapsed : 24 * 60 - elapsed) * MINUTE_MS;
  }
  return n;
}

export function nextRun(spec: CronSpec, from: Date, tz: string): Date | null {
  let t = Math.floor(from.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  for (let i = 0; i < MAX_STEPS; i++) {
    const d = new Date(t);
    const p = zonedParts(d, tz);
    if (!dayMatches(spec, p)) {
      t = startOfNextDay(t, tz);
      continue;
    }
    if (!spec.hour.has(p.hour)) {
      t += (60 - p.minute) * MINUTE_MS;
      continue;
    }
    if (!spec.minute.has(p.minute)) {
      t += MINUTE_MS;
      continue;
    }
    return d;
  }
  return null;
}

export function nextRuns(spec: CronSpec, from: Date, tz: string, count: number): Date[] {
  const out: Date[] = [];
  let cursor = from;
  for (let i = 0; i < count; i++) {
    const n = nextRun(spec, cursor, tz);
    if (!n) break;
    out.push(n);
    cursor = n;
  }
  return out;
}
