// Spec 007 — garde-fou gradué des runs autonomes : POLITIQUE PURE.
//
// Aucune I/O ici : pas de DB, pas de settings, pas d'horloge réelle. Les
// compteurs sont alimentés par la surface (boucle agentique, moteur) via
// `recordTool` / `recordTurn`, les seuils sont passés à chaque battement, la
// date est injectée. Une seule décision par battement :
//
//   healthy → steering → constrained → (stopped si hard_stop)
//
// Règles d'échelle (patron Munder Difflin `breaker.ts`, mécanisme cité, jamais
// copié) : montée d'UN cran par battement quand au moins un déclencheur est
// actif, descente d'un cran par battement sain, action émise à l'escalade
// seulement. Sans `hard_stop`, le plafond est `constrained` : le garde-fou
// retire des capacités (outils à effet de bord), jamais des tours.
//
// Le motif (`reason`) est un gabarit statique : identifiant d'outil et
// compteurs, JAMAIS une valeur d'argument ni un texte venu du modèle — il est
// réinjecté au modèle et persisté dans l'audit.

import { createHash } from "node:crypto";

export type GuardLevel = "healthy" | "steering" | "constrained" | "stopped";
export const GUARD_LEVELS: readonly GuardLevel[] = ["healthy", "steering", "constrained", "stopped"];

export type GuardTrigger =
  | "repeated_calls"
  | "error_streak"
  | "token_velocity"
  | "run_cost"
  | "daily_budget"
  | "no_progress";

/** Seuils relus à chaque battement (cf. guard/config.ts, mêmes noms que les settings). */
export interface GuardThresholds {
  enabled: boolean;
  hard_stop: boolean;
  repeated_calls: number;
  error_streak: number;
  no_progress_beats: number;
  /** 0 = désactivé (aucun `usage` réel remonté par les drivers aujourd'hui). */
  token_velocity_per_min: number;
  run_cost_soft_ratio: number;
  daily_budget_soft_ratio: number;
  grace_iterations: number;
}

export interface BeatInput {
  /** Tours modèle déjà effectués (grâce au démarrage). */
  iteration: number;
  costUsd: number;
  /** Plafond $ du run ; 0 = désactivé. */
  maxCostUsd: number;
  dailyCostUsd: number;
  /** Budget quotidien ; 0 = désactivé. */
  dailyBudgetUsd: number;
  /** Coût estimé du tour à venir (la surface passe le dernier tour observé) ; défaut 0. */
  estimatedTurnUsd?: number;
  /** Ce run est le plus dépensier des runs actifs (blâme unique). */
  topSpender: boolean;
  nowMs: number;
}

export interface GuardDecision {
  beat: number;
  from: GuardLevel;
  level: GuardLevel;
  changed: boolean;
  escalated: boolean;
  triggers: GuardTrigger[];
  /** Motif statique du palier courant (null si healthy). */
  reason: string | null;
  /** Message `role:"user"` à pousser au modèle — uniquement à l'escalade vers steering/constrained. */
  steerMessage: string | null;
  /** true ⇔ palier `stopped` (atteignable seulement avec hard_stop). */
  stop: boolean;
}

export const STEER_MESSAGE_MAX_CHARS = 600;
const REASON_MAX_CHARS = 200;
const ARG_STRING_CAP = 4_096;
const VELOCITY_WINDOW_TURNS = 3;

const STEER_TEMPLATE = (reason: string): string =>
  `[Garde-fou boby — pilotage] Signal : ${reason}. Ne répète pas le même appel, ` +
  `résume ce que tu as essayé, conclus ou propose une autre voie.`;
const CONSTRAIN_TEMPLATE = (reason: string): string =>
  `[Garde-fou boby — palier constrained] Signal : ${reason}. Les outils à effet de bord ` +
  `sont refusés jusqu'à récupération : termine en lecture seule, résume ce que tu as essayé et conclus.`;
const RECOVERY_REASON = "récupération en cours (battement sain)";

/** Canonise les args : clés triées récursivement, chaînes tronquées à 4 096 caractères. */
function canonical(value: unknown): unknown {
  if (typeof value === "string") return value.length > ARG_STRING_CAP ? value.slice(0, ARG_STRING_CAP) : value;
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Clé d'appel : sha256(tool_id + args canonisés). Jamais les valeurs en clair. */
export function toolSignature(tool_id: string, args: Record<string, unknown>): string {
  let json: string;
  try {
    json = JSON.stringify(canonical(args)) ?? "null";
  } catch {
    json = "[non sérialisable]";
  }
  return createHash("sha256").update(`${tool_id}\n${json}`).digest("hex");
}

/**
 * Palier d'une mission moteur selon sa dépense cumulée. Le cap $ de mission est
 * une borne budgétaire (famille `cost_exceeded`) : atteint, il arrête sans
 * attendre `hard_stop`. Cap 0 = désactivé.
 */
export function missionCostLevel(spentUsd: number, capUsd: number, softRatio: number): GuardLevel {
  if (!(capUsd > 0)) return "healthy";
  if (spentUsd >= capUsd) return "stopped";
  if (spentUsd >= softRatio * capUsd) return "steering";
  return "healthy";
}

export class RunGuard {
  private readonly progressTools: ReadonlySet<string>;
  private current: GuardLevel = "healthy";
  private beats = 0;
  private lastSignature: string | null = null;
  private lastToolId: string | null = null;
  private sameStreak = 0;
  private errorStreak = 0;
  private readonly seen = new Set<string>();
  private progressMarks = 0;
  private marksAtLastBeat = 0;
  private noProgressBeats = 0;
  private exemptBeats = 0;
  private readonly turns: Array<{ tokens: number; atMs: number }> = [];

  constructor(opts: { progressTools?: ReadonlySet<string> } = {}) {
    this.progressTools = opts.progressTools ?? new Set();
  }

  get level(): GuardLevel {
    return this.current;
  }

  /** Un appel d'outil observé (succès inclus) : séries, horloges de progrès. */
  recordTool(tool_id: string, args: Record<string, unknown>, ok: boolean): void {
    const signature = toolSignature(tool_id, args);
    this.sameStreak = signature === this.lastSignature ? this.sameStreak + 1 : 1;
    this.lastSignature = signature;
    this.lastToolId = tool_id;
    this.errorStreak = ok ? 0 : this.errorStreak + 1;
    if (!this.seen.has(signature)) {
      this.seen.add(signature);
      this.progressMarks++;
    } else if (ok && this.progressTools.has(tool_id)) {
      this.progressMarks++;
    }
  }

  /** Un tour modèle : texte assistant (progrès) + volume de sortie (vélocité). */
  recordTurn(content: string, outChars: number, nowMs: number): void {
    if (content.trim().length > 0) this.progressMarks++;
    this.turns.push({ tokens: Math.ceil(Math.max(0, outChars) / 4), atMs: nowMs });
    if (this.turns.length > VELOCITY_WINDOW_TURNS) this.turns.shift();
  }

  /** Neutralise vélocité et no-progress pendant `beats` battements (compaction future). */
  exempt(_reason: "compaction", beats: number): void {
    this.exemptBeats = Math.max(this.exemptBeats, Math.max(0, Math.floor(beats)));
  }

  private velocityPerMin(): number {
    if (this.turns.length < 2) return 0;
    const first = this.turns[0]!;
    const last = this.turns[this.turns.length - 1]!;
    const elapsedMs = last.atMs - first.atMs;
    if (!(elapsedMs > 0)) return 0;
    const tokens = this.turns.reduce((sum, t) => sum + t.tokens, 0);
    return tokens / (elapsedMs / 60_000);
  }

  beat(input: BeatInput, t: GuardThresholds): GuardDecision {
    this.beats++;
    const from = this.current;
    const volatileExempt = input.iteration < t.grace_iterations || this.exemptBeats > 0;
    if (this.exemptBeats > 0) this.exemptBeats--;
    const progressed = this.progressMarks > this.marksAtLastBeat;
    this.marksAtLastBeat = this.progressMarks;
    this.noProgressBeats = progressed ? 0 : this.noProgressBeats + 1;

    const triggers: GuardTrigger[] = [];
    const labels: string[] = [];
    if (t.enabled) {
      if (this.sameStreak >= t.repeated_calls) {
        triggers.push("repeated_calls");
        labels.push(`appels d'outil identiques répétés (${this.sameStreak}× ${this.lastToolId ?? "?"})`);
      }
      if (this.errorStreak >= t.error_streak) {
        triggers.push("error_streak");
        labels.push(`erreurs d'outil consécutives (${this.errorStreak})`);
      }
      if (!volatileExempt && t.token_velocity_per_min > 0) {
        const velocity = this.velocityPerMin();
        if (velocity >= t.token_velocity_per_min) {
          triggers.push("token_velocity");
          labels.push(`vélocité de sortie élevée (${Math.round(velocity)} tokens/min)`);
        }
      }
      if (input.maxCostUsd > 0 && input.costUsd >= t.run_cost_soft_ratio * input.maxCostUsd) {
        triggers.push("run_cost");
        labels.push(`${Math.round(t.run_cost_soft_ratio * 100)} % du plafond $ du run atteint`);
      }
      const nextTurnUsd = input.estimatedTurnUsd ?? 0;
      if (
        input.dailyBudgetUsd > 0 && input.topSpender &&
        input.dailyCostUsd + nextTurnUsd >= t.daily_budget_soft_ratio * input.dailyBudgetUsd
      ) {
        triggers.push("daily_budget");
        labels.push(`${Math.round(t.daily_budget_soft_ratio * 100)} % du budget quotidien atteint (run le plus dépensier)`);
      }
      if (!volatileExempt && this.noProgressBeats >= t.no_progress_beats) {
        triggers.push("no_progress");
        labels.push(`aucun progrès depuis ${this.noProgressBeats} battements`);
      }
    }

    const idx = GUARD_LEVELS.indexOf(from);
    const cap = t.hard_stop ? GUARD_LEVELS.length - 1 : GUARD_LEVELS.indexOf("constrained");
    const next = !t.enabled ? 0 : triggers.length > 0 ? Math.min(idx + 1, cap) : Math.max(idx - 1, 0);
    const level = GUARD_LEVELS[next]!;
    const escalated = next > idx;
    const reason = level === "healthy"
      ? null
      : triggers.length > 0 ? labels.join(" ; ").slice(0, REASON_MAX_CHARS) : RECOVERY_REASON;
    let steerMessage: string | null = null;
    if (escalated && reason !== null && level === "steering") steerMessage = STEER_TEMPLATE(reason);
    else if (escalated && reason !== null && level === "constrained") steerMessage = CONSTRAIN_TEMPLATE(reason);
    if (steerMessage !== null && steerMessage.length > STEER_MESSAGE_MAX_CHARS) {
      steerMessage = steerMessage.slice(0, STEER_MESSAGE_MAX_CHARS);
    }
    this.current = level;
    return {
      beat: this.beats,
      from,
      level,
      changed: next !== idx,
      escalated,
      triggers,
      reason,
      steerMessage,
      stop: level === "stopped",
    };
  }
}

/**
 * Cap $ d'un job (déclencheur 7) : la prochaine transition RUNNING ferait
 * dépasser `capUsd` avec `runningCount + 1` spawns estimés à `perRunUsd`. Cap 0 = désactivé.
 */
export function jobCostCap(runningCount: number, perRunUsd: number, capUsd: number): { projectedUsd: number; exceeded: boolean } {
  const projectedUsd = (Math.max(0, runningCount) + 1) * Math.max(0, perRunUsd);
  return { projectedUsd, exceeded: capUsd > 0 && projectedUsd > capUsd };
}

/**
 * Registre EN MÉMOIRE des coûts : runs actifs (blâme du plus dépensier pour le
 * déclencheur budget quotidien) et dépense cumulée par mission moteur. Rien
 * n'est persisté : un redémarrage repart de zéro, comme les compteurs de run.
 */
export class RunCostLedger {
  private readonly active = new Map<string, number>();
  private readonly missions = new Map<string, number>();

  note(runKey: string, deltaUsd: number, missionId?: string): void {
    if (!Number.isFinite(deltaUsd) || deltaUsd < 0) return;
    this.active.set(runKey, (this.active.get(runKey) ?? 0) + deltaUsd);
    if (missionId) this.missions.set(missionId, (this.missions.get(missionId) ?? 0) + deltaUsd);
  }

  /** true si aucun autre run actif n'a dépensé strictement plus (égalité = blâmé). */
  isTopSpender(runKey: string): boolean {
    const own = this.active.get(runKey);
    if (own === undefined) return false;
    for (const spent of this.active.values()) if (spent > own) return false;
    return true;
  }

  forgetRun(runKey: string): void {
    this.active.delete(runKey);
  }

  missionSpendUsd(missionId: string): number {
    return this.missions.get(missionId) ?? 0;
  }

  forgetMission(missionId: string): void {
    this.missions.delete(missionId);
  }

  _resetForTest(): void {
    this.active.clear();
    this.missions.clear();
  }
}

export const runCostLedger = new RunCostLedger();
