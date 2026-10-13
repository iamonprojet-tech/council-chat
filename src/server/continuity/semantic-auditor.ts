import { canonicalJson, compareCodeUnits } from "./canonical.ts";
import { normalizeSourceReferences, sourceReferenceKind, type SourceReference } from "./source-reference.ts";

export interface SemanticAuditCandidate {
  suggestion_id: string;
  statement: string;
  source_references: SourceReference[];
}

export interface SemanticAuditSuggestion {
  contradictions_candidate: SemanticAuditCandidate[];
  missing_context_candidate: SemanticAuditCandidate[];
  drift_candidate: SemanticAuditCandidate[];
  narrative_handoff_candidate: SemanticAuditCandidate[];
  source_references: SourceReference[];
}

export interface SemanticAuditInput {
  mission_id: string;
  contract_sha256: string;
  capsule_sha256: string;
}

export interface SemanticAuditor {
  suggest(input: Readonly<SemanticAuditInput>): Promise<SemanticAuditSuggestion>;
}

export const semanticAuditor: SemanticAuditor | null = null;

const ROOT_KEYS = [
  "contradictions_candidate",
  "missing_context_candidate",
  "drift_candidate",
  "narrative_handoff_candidate",
  "source_references",
] as const;

function parseReferences(value: unknown): SourceReference[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error("Semantic Auditor: références invalides");
  for (const reference of value) sourceReferenceKind(reference as SourceReference);
  return value.length === 0 ? [] : normalizeSourceReferences(value as SourceReference[]);
}

function parseCandidates(value: unknown, field: string): SemanticAuditCandidate[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error(`Semantic Auditor ${field}: liste invalide`);
  const records = value.map((candidate) => {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error(`Semantic Auditor ${field}: objet candidat requis`);
    }
    const record = candidate as Record<string, unknown>;
    if (canonicalJson(Object.keys(record).sort(compareCodeUnits))
        !== canonicalJson(["source_references", "statement", "suggestion_id"])) {
      throw new Error(`Semantic Auditor ${field}: champs exacts requis`);
    }
    if (typeof record.suggestion_id !== "string" || record.suggestion_id.trim() === ""
        || typeof record.statement !== "string" || record.statement.trim() === ""
        || record.statement.length > 2_000) {
      throw new Error(`Semantic Auditor ${field}: contenu invalide`);
    }
    return {
      suggestion_id: record.suggestion_id.trim(),
      statement: record.statement.trim(),
      source_references: parseReferences(record.source_references),
    };
  }).sort((a, b) => compareCodeUnits(a.suggestion_id, b.suggestion_id));
  if (new Set(records.map((record) => record.suggestion_id)).size !== records.length) {
    throw new Error(`Semantic Auditor ${field}: suggestion dupliquée`);
  }
  return records;
}

export function parseSemanticAuditSuggestion(raw: unknown): SemanticAuditSuggestion {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Semantic Auditor: objet requis");
  }
  const value = raw as Record<string, unknown>;
  if (canonicalJson(Object.keys(value).sort(compareCodeUnits))
      !== canonicalJson([...ROOT_KEYS].sort(compareCodeUnits))) {
    throw new Error("Semantic Auditor: champs exacts requis");
  }
  return {
    contradictions_candidate: parseCandidates(value.contradictions_candidate, "contradictions_candidate"),
    missing_context_candidate: parseCandidates(value.missing_context_candidate, "missing_context_candidate"),
    drift_candidate: parseCandidates(value.drift_candidate, "drift_candidate"),
    narrative_handoff_candidate: parseCandidates(value.narrative_handoff_candidate, "narrative_handoff_candidate"),
    source_references: parseReferences(value.source_references),
  };
}
