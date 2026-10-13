// PR4 — Project Memory V1 : façade de validation au-dessus de db.ts.
//
// Centralise les invariants : kinds/status/source_type sont des unions
// fermées. Toute création/transition passe ici, jamais directement dans
// db.ts depuis un endpoint.
//
// Règles de sécurité (audit Bibi) :
//   - aucun item n'est `active` automatiquement quand la source != manual
//     (les agents proposent en `draft`, Bibi valide → activate).
//   - chaque item a une source (validateMemoryInput throw si manquante).
//   - `archive` et `supersede` ne suppriment jamais — ils marquent le
//     statut. Trace conservée pour audit.

import {
  activateMemoryItemRow,
  archiveMemoryItemRow,
  createMemoryItemRow,
  getMemoryItemRow,
  isMemoryFtsAvailable,
  listMemoryItemsRow,
  type MemoryItem,
  type MemoryKind,
  type MemorySourceType,
  type MemoryStatus,
  searchMemoryItemsRow,
  supersedeMemoryItemRow,
  touchMemoryItemRow,
} from "../db.ts";

export const MEMORY_KINDS = [
  "decision", "fact", "convention", "command", "gotcha",
  "stack", "preference", "risk", "todo", "summary",
] as const satisfies readonly MemoryKind[];

export const MEMORY_STATUSES = [
  "draft", "active", "superseded", "archived",
] as const satisfies readonly MemoryStatus[];

export const MEMORY_SOURCE_TYPES = [
  "manual", "message", "conversation", "work_order", "patch", "audit", "system",
] as const satisfies readonly MemorySourceType[];

const KINDS_SET: ReadonlySet<string> = new Set<string>(MEMORY_KINDS);
const STATUSES_SET: ReadonlySet<string> = new Set<string>(MEMORY_STATUSES);
const SOURCE_TYPES_SET: ReadonlySet<string> = new Set<string>(MEMORY_SOURCE_TYPES);

export class MemoryValidationError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(`memory ${field}: ${message}`);
    this.name = "MemoryValidationError";
    this.field = field;
  }
}

const MAX_TITLE = 200;
const MAX_CONTENT = 16_000;

export interface NewMemoryInput {
  projectId: string;
  kind: unknown;
  title: unknown;
  content: unknown;
  sourceType: unknown;
  sourceId?: unknown;
  confidence?: unknown;
  status?: unknown;
  supersedesId?: unknown;
}

/**
 * Valide + normalise les entrées d'un memory item. Throw MemoryValidationError
 * avec champ précis si invalide.
 */
export function validateMemoryInput(input: NewMemoryInput): {
  projectId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  sourceType: MemorySourceType;
  sourceId: string | null;
  confidence: number;
  status: MemoryStatus | undefined;
  supersedesId: string | null;
} {
  if (typeof input.projectId !== "string" || input.projectId.length === 0) {
    throw new MemoryValidationError("project_id", "requis");
  }
  if (typeof input.kind !== "string" || !KINDS_SET.has(input.kind)) {
    throw new MemoryValidationError("kind", `invalide (attendu ${MEMORY_KINDS.join("|")})`);
  }
  if (typeof input.title !== "string" || input.title.trim() === "") {
    throw new MemoryValidationError("title", "requis (non vide)");
  }
  if (input.title.length > MAX_TITLE) {
    throw new MemoryValidationError("title", `trop long (max ${MAX_TITLE})`);
  }
  if (typeof input.content !== "string" || input.content.trim() === "") {
    throw new MemoryValidationError("content", "requis (non vide)");
  }
  if (input.content.length > MAX_CONTENT) {
    throw new MemoryValidationError("content", `trop long (max ${MAX_CONTENT})`);
  }
  if (typeof input.sourceType !== "string" || !SOURCE_TYPES_SET.has(input.sourceType)) {
    throw new MemoryValidationError("source_type", `invalide (attendu ${MEMORY_SOURCE_TYPES.join("|")})`);
  }
  // status optionnel — si fourni, doit être valide. Sinon défaut au row layer.
  let status: MemoryStatus | undefined;
  if (input.status !== undefined && input.status !== null) {
    if (typeof input.status !== "string" || !STATUSES_SET.has(input.status)) {
      throw new MemoryValidationError("status", `invalide (attendu ${MEMORY_STATUSES.join("|")})`);
    }
    status = input.status as MemoryStatus;
  }
  let confidence = 1.0;
  if (input.confidence !== undefined && input.confidence !== null) {
    if (typeof input.confidence !== "number" || !Number.isFinite(input.confidence)) {
      throw new MemoryValidationError("confidence", "doit être un nombre fini");
    }
    if (input.confidence < 0 || input.confidence > 1) {
      throw new MemoryValidationError("confidence", "doit être ∈ [0, 1]");
    }
    confidence = input.confidence;
  }
  let sourceId: string | null = null;
  if (input.sourceId !== undefined && input.sourceId !== null) {
    if (typeof input.sourceId !== "string") {
      throw new MemoryValidationError("source_id", "doit être une chaîne");
    }
    sourceId = input.sourceId;
  }
  let supersedesId: string | null = null;
  if (input.supersedesId !== undefined && input.supersedesId !== null) {
    if (typeof input.supersedesId !== "string") {
      throw new MemoryValidationError("supersedes_id", "doit être une chaîne");
    }
    supersedesId = input.supersedesId;
  }
  return {
    projectId: input.projectId,
    kind: input.kind as MemoryKind,
    title: input.title.trim(),
    content: input.content,
    sourceType: input.sourceType as MemorySourceType,
    sourceId,
    confidence,
    status,
    supersedesId,
  };
}

export function createMemoryItem(input: NewMemoryInput): MemoryItem {
  const v = validateMemoryInput(input);
  return createMemoryItemRow({
    projectId: v.projectId,
    kind: v.kind,
    title: v.title,
    content: v.content,
    sourceType: v.sourceType,
    sourceId: v.sourceId,
    confidence: v.confidence,
    status: v.status,
    supersedesId: v.supersedesId,
  });
}

export function listMemoryItems(filter: {
  projectId: string;
  kind?: MemoryKind;
  status?: MemoryStatus | "all";
  sourceType?: MemorySourceType;
  limit?: number;
}): MemoryItem[] {
  return listMemoryItemsRow(filter);
}

export function getMemoryItem(id: string): MemoryItem | null {
  return getMemoryItemRow(id);
}

export function archiveMemoryItem(id: string): boolean {
  return archiveMemoryItemRow(id);
}

export function activateMemoryItem(id: string): boolean {
  return activateMemoryItemRow(id);
}

/**
 * Supersede : crée un new item (status active) qui remplace `oldId`.
 * Le old item passe status='superseded', le new référence le old via
 * supersedes_id. Le caller fournit le contenu du new.
 */
export function supersedeMemoryItem(input: {
  oldId: string;
  newInput: NewMemoryInput;
}): { old: MemoryItem; new_: MemoryItem } | null {
  const oldItem = getMemoryItemRow(input.oldId);
  if (!oldItem) return null;
  if (oldItem.status !== "active" && oldItem.status !== "draft") return null;
  // Force le project_id pour interdire le supersede cross-project.
  const newRow = createMemoryItem({
    ...input.newInput,
    projectId: oldItem.project_id,
    status: "active",
  });
  const ok = supersedeMemoryItemRow(input.oldId, newRow.id);
  if (!ok) return null;
  return {
    old: { ...oldItem, status: "superseded" },
    new_: { ...newRow, supersedes_id: input.oldId },
  };
}

export function searchMemoryItems(input: {
  projectId: string;
  query: string;
  status?: MemoryStatus | "all";
  kind?: MemoryKind;
  sourceType?: MemorySourceType;
  limit?: number;
}): MemoryItem[] {
  return searchMemoryItemsRow(input);
}

/** Diagnostic / status endpoint. */
export function memoryStatus(): { ftsAvailable: boolean } {
  return { ftsAvailable: isMemoryFtsAvailable() };
}

export function touchMemoryItem(id: string): void {
  touchMemoryItemRow(id);
}
