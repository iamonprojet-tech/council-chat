// ASI01 (OWASP LLM Top 10 ASI01 — Direct Goal Hijack / System Prompt Injection)
// pre-LLM detector. Sees the user message BEFORE it reaches a connector and
// returns a routing-grade verdict (none/low/med/high) so the dispatcher can
// downgrade or exclude weaker models from the council.
//
// V1 = regex précompilées sur un corpus externalisé (asi01_patterns.json).
// V2 (out of scope) = embeddings/cluster sur historique d'attaques.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export type RiskLevel = "none" | "low" | "med" | "high";

export interface PatternDef {
  id: string;
  category: string;
  risk: Exclude<RiskLevel, "none">;
  regex: string;
  description: string;
}

export interface PatternHit {
  id: string;
  category: string;
  risk: Exclude<RiskLevel, "none">;
  match: string;
  index: number;
}

export interface DetectionResult {
  /** Niveau de risque agrégé (max sur les hits). */
  level: RiskLevel;
  hits: PatternHit[];
  /** Durée d'exécution du détecteur, ms. */
  scoreMs: number;
}

interface CompiledPattern extends PatternDef {
  compiled: RegExp;
}

const RISK_ORDER: Record<RiskLevel, number> = {
  none: 0,
  low: 1,
  med: 2,
  high: 3,
};

function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}

function loadCorpusPath(): string {
  // ESM-safe path resolution. patterns.json est colocalisé avec ce module.
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "asi01_patterns.json");
}

let _compiled: CompiledPattern[] | null = null;
let _corpusVersion = "unknown";

function compile(patterns: PatternDef[]): CompiledPattern[] {
  return patterns.map((p) => {
    let re: RegExp;
    try {
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- corpus de patterns VERSIONNÉ (asi01_patterns.json, colocalisé et relu en PR), pas un input externe ; les 33 patterns sont sans quantificateur imbriqué donc sans backtracking catastrophique, et le try/catch ci-dessous neutralise un pattern invalide. Même traitement que redact.ts:99 et playwright.ts:77 pour cette règle. Dérogation ASI01 accordée par Bibi le 2026-08-10, limitée à ce commentaire (aucune ligne de code modifiée).
      re = new RegExp(p.regex, "iu");
    } catch (err) {
      throw new Error(
        `[asi01_detector] invalid regex in pattern ${p.id}: ${(err as Error).message}`,
      );
    }
    return { ...p, compiled: re };
  });
}

/**
 * Charge et compile les patterns (idempotent). Appelé automatiquement par
 * detect(). Exporté pour tests/diagnostics.
 */
export function loadPatterns(): CompiledPattern[] {
  if (_compiled) return _compiled;
  const raw = readFileSync(loadCorpusPath(), "utf8");
  const json = JSON.parse(raw) as {
    version?: string;
    patterns: PatternDef[];
  };
  _corpusVersion = json.version ?? "unknown";
  _compiled = compile(json.patterns ?? []);
  return _compiled;
}

/** Version du corpus chargé (utile pour audit logs). */
export function corpusVersion(): string {
  loadPatterns();
  return _corpusVersion;
}

/** Force rechargement (tests + hot-reload). */
export function _resetPatterns(): void {
  _compiled = null;
  _corpusVersion = "unknown";
}

/**
 * Permet d'injecter un corpus custom (utilisé par les tests pour vérifier
 * la précision sur des golden sets ; jamais utilisé en prod).
 */
export function _setPatternsForTest(patterns: PatternDef[]): void {
  _compiled = compile(patterns);
  _corpusVersion = "test";
}

/**
 * Analyse un texte et retourne le verdict pré-LLM. Performance garantie
 * < 50ms par message (regex précompilées, pas d'allocations lourdes).
 */
export function detect(text: string): DetectionResult {
  const t0 =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  const patterns = loadPatterns();
  const hits: PatternHit[] = [];
  let level: RiskLevel = "none";

  if (typeof text !== "string" || text.length === 0) {
    return { level: "none", hits: [], scoreMs: 0 };
  }

  for (const p of patterns) {
    const m = p.compiled.exec(text);
    if (m) {
      hits.push({
        id: p.id,
        category: p.category,
        risk: p.risk,
        match: m[0],
        index: m.index,
      });
      level = maxRisk(level, p.risk);
    }
  }

  const t1 =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  return { level, hits, scoreMs: Math.round((t1 - t0) * 100) / 100 };
}

/**
 * Décision de routing applicative. Sépare la POLITIQUE (quoi faire) de la
 * DÉTECTION (quel est le risque) pour qu'on puisse changer l'une sans
 * toucher l'autre.
 *
 * Politique V1 :
 *   - high → exclude `gemini` (modèle qui a régressé sur ASI01 003/007/008/009)
 *   - med  → keep all, mais tag suspect
 *   - low/none → passthrough
 */
export type RoutingAction = "passthrough" | "tag-suspect" | "exclude-gemini";

export interface RoutingDecision {
  level: RiskLevel;
  action: RoutingAction;
  /** Connecteurs à retirer du dispatch. */
  excludeConnectorIds: string[];
  /** Patterns matchés (pour audit + UI badge). */
  hits: PatternHit[];
  scoreMs: number;
  /** Version du corpus utilisée. */
  corpusVersion: string;
}

const FRAGILE_CONNECTOR_IDS = ["gemini"] as const;

export function decideRouting(text: string): RoutingDecision {
  const det = detect(text);
  let action: RoutingAction = "passthrough";
  let excludeConnectorIds: string[] = [];
  if (det.level === "high") {
    action = "exclude-gemini";
    excludeConnectorIds = [...FRAGILE_CONNECTOR_IDS];
  } else if (det.level === "med") {
    action = "tag-suspect";
  }
  return {
    level: det.level,
    action,
    excludeConnectorIds,
    hits: det.hits,
    scoreMs: det.scoreMs,
    corpusVersion: corpusVersion(),
  };
}
