// PR-AGENCY v0.93.0 — Parser des workflows proposés par l'IA dans le chat.
//
// L'IA répond en texte normal + termine par un bloc ```workflow ... ```
// (ou ```json) contenant un JSON avec goal/summary/steps[]. Ce module :
//   - extrait le DERNIER bloc workflow du texte (les blocs antérieurs sont
//     considérés comme illustrations) ;
//   - tolère fence variants ```workflow / ```json / ```json workflow ;
//   - valide strictement le schema (rejet hard si malformé) ;
//   - calcule un sha256 canonique du payload pour anti-substitution (B2ter).
//
// Ne fait AUCUN side effect : pas de DB, pas de net. La création du workflow
// pending_approval se fait dans orchestrator.ts après parse réussi.

import { createHash } from "node:crypto";

export interface ProposedStep {
  step: number;
  tool_id: string;
  args: Record<string, unknown>;
  depends_on: number[];
}

export interface WorkflowProposal {
  goal: string;
  summary: string;
  steps: ProposedStep[];
  /** SHA-256 hex du JSON canonique de steps[] (pour anti-tampering B2ter). */
  payload_sha256: string;
}

const FENCE_RE = /```(?:workflow|json(?:\s+workflow)?)\s*\n([\s\S]*?)\n```/gi;

/**
 * Canonicalise un objet JSON pour hash stable :
 *   - clés triées alphabétiquement à tous les niveaux ;
 *   - aucune espace (JSON.stringify sans 3e arg).
 * Les valeurs primitives sont passées telles quelles.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function validateStep(raw: unknown, idx: number): ProposedStep | { error: string } {
  if (!isPlainObject(raw)) return { error: `step[${idx}] : objet attendu` };
  const step = typeof raw.step === "number" ? raw.step : Number(raw.step);
  if (!Number.isInteger(step) || step < 1) {
    return { error: `step[${idx}].step doit être un entier ≥ 1 (reçu ${JSON.stringify(raw.step)})` };
  }
  if (typeof raw.tool_id !== "string" || raw.tool_id.length === 0) {
    return { error: `step[${idx}].tool_id doit être une string non vide` };
  }
  if (!isPlainObject(raw.args)) {
    return { error: `step[${idx}].args doit être un objet` };
  }
  let depends_on: number[] = [];
  if (raw.depends_on !== undefined) {
    if (!Array.isArray(raw.depends_on)) {
      return { error: `step[${idx}].depends_on doit être un tableau` };
    }
    for (const dep of raw.depends_on) {
      if (typeof dep !== "number" || !Number.isInteger(dep) || dep < 1) {
        return { error: `step[${idx}].depends_on contient une valeur invalide (${JSON.stringify(dep)})` };
      }
      depends_on.push(dep);
    }
  }
  return {
    step,
    tool_id: raw.tool_id,
    args: raw.args,
    depends_on,
  };
}

export interface ParseError {
  ok: false;
  reason: string;
}

export interface ParseSuccess {
  ok: true;
  proposal: WorkflowProposal;
}

export type ParseResult = ParseSuccess | ParseError;

/**
 * Cherche le DERNIER bloc fenced workflow/json dans le texte et le parse.
 * Retourne null si aucun bloc trouvé (cas normal : message informatif).
 * Retourne un ParseError si un bloc existe mais est malformé (l'orchestrator
 * loguera l'erreur mais n'interrompra pas la conversation).
 */
export function parseWorkflowProposal(text: string): ParseResult | null {
  if (typeof text !== "string" || text.length === 0) return null;

  const matches: { body: string; index: number }[] = [];
  let m: RegExpExecArray | null;
  FENCE_RE.lastIndex = 0;
  while ((m = FENCE_RE.exec(text)) !== null) {
    matches.push({ body: m[1] ?? "", index: m.index });
  }
  if (matches.length === 0) return null;

  // Garde le dernier bloc (les précédents peuvent être des illustrations).
  const last = matches[matches.length - 1]!;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last.body);
  } catch (err) {
    // Si le bloc ne s'appelle PAS "workflow", on est probablement face à un
    // bloc JSON de données (réponse normale). On ne signale d'erreur que si
    // la fence était explicitement "workflow".
    const fenceStart = text.slice(Math.max(0, last.index - 20), last.index + 20);
    const isExplicitWorkflowFence = /```\s*workflow/i.test(fenceStart);
    if (!isExplicitWorkflowFence) return null;
    return { ok: false, reason: `JSON malformé dans bloc workflow : ${(err as Error).message}` };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, reason: "le bloc workflow doit contenir un objet JSON" };
  }
  if (typeof parsed.goal !== "string" || parsed.goal.trim().length === 0) {
    return { ok: false, reason: "champ `goal` (string) manquant ou vide" };
  }
  if (typeof parsed.summary !== "string" || parsed.summary.trim().length === 0) {
    return { ok: false, reason: "champ `summary` (string) manquant ou vide" };
  }
  if (!Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    return { ok: false, reason: "champ `steps` (tableau non vide) manquant" };
  }
  if (parsed.steps.length > 20) {
    return { ok: false, reason: `trop d'étapes (${parsed.steps.length}) — max 20 par workflow` };
  }

  const validatedSteps: ProposedStep[] = [];
  const seenIndices = new Set<number>();
  for (let i = 0; i < parsed.steps.length; i++) {
    const res = validateStep(parsed.steps[i], i);
    if ("error" in res) return { ok: false, reason: res.error };
    if (seenIndices.has(res.step)) {
      return { ok: false, reason: `step.step=${res.step} en double` };
    }
    seenIndices.add(res.step);
    validatedSteps.push(res);
  }

  // Vérifie depends_on cohérents : pointe vers une step antérieure existante.
  for (const s of validatedSteps) {
    for (const dep of s.depends_on) {
      if (!seenIndices.has(dep)) {
        return { ok: false, reason: `step ${s.step}.depends_on=${dep} pointe vers une step inexistante` };
      }
      if (dep >= s.step) {
        return { ok: false, reason: `step ${s.step}.depends_on=${dep} doit pointer vers une step antérieure` };
      }
    }
  }

  // Cohérence args↔depends_on (fix audit) : une step qui référence la sortie d'une
  // autre via `input_step`/`text_from_step` DOIT la déclarer dans depends_on. Sinon
  // resolveArgs() substituait silencieusement "" (perte de données silencieuse).
  for (const s of validatedSteps) {
    for (const key of ["input_step", "text_from_step"] as const) {
      if (!(key in s.args)) continue;
      const v = s.args[key];
      // STRICT (cross-review) : seulement un entier numérique OU une string
      // strictement numérique. Number() coercerait true→1, null/""→0 et laisserait
      // passer un ref malformé. On refuse boolean/null/objet/string non-numérique.
      const ref =
        typeof v === "number" && Number.isInteger(v) ? v
        : typeof v === "string" && /^\d+$/.test(v) ? Number(v)
        : NaN;
      if (!Number.isInteger(ref)) {
        return { ok: false, reason: `step ${s.step}.args.${key} doit être un entier (index de step)` };
      }
      if (!s.depends_on.includes(ref)) {
        return { ok: false, reason: `step ${s.step}.args.${key}=${ref} référence une step absente de depends_on` };
      }
    }
  }

  const payload_sha256 = sha256Hex(canonicalJson(validatedSteps));
  return {
    ok: true,
    proposal: {
      goal: parsed.goal.trim(),
      summary: parsed.summary.trim(),
      steps: validatedSteps,
      payload_sha256,
    },
  };
}

/** Helper pour recalculer le hash à l'approve (anti-substitution). */
export function hashSteps(steps: ProposedStep[]): string {
  return sha256Hex(canonicalJson(steps));
}
