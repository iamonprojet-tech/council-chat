// Spec 009 — Validation d'une skill (SKILL.md) : format agentskills.io, noms
// réservés, bornes de taille, sécurité.
//
// Une skill est du texte injecté dans le system prompt de modèles : toute skill
// est traitée comme UNTRUSTED (AGENTS.md §1), qu'elle vienne d'un fichier posé
// par Bibi ou d'un agent. On IMPORTE les détecteurs existants, jamais modifiés :
//   - `scanToolOutput` (security/tool_output_guard.ts) : `dangerous` ⇒ refus,
//     `suspicious` ⇒ acceptée mais `flagged` (reste `draft` tant que Bibi n'active pas) ;
//   - heuristique secret : `containsSecretHeuristic` (memory_v2/indexer.ts) +
//     motifs du redactor (redact.ts) ⇒ refus dont le message est EXACTEMENT
//     « secret potentiel détecté » — jamais la valeur, jamais un préfixe.

import { createHash } from "node:crypto";

import { redact } from "../redact.ts";
import { containsSecretHeuristic } from "../memory_v2/indexer.ts";
import { scanToolOutput } from "../security/tool_output_guard.ts";
import { parseSkillFile } from "./frontmatter.ts";

export const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
export const MAX_NAME = 64;
export const MAX_DESCRIPTION = 1024;
/** = MAX_CONTENT de memory/items.ts. */
export const MAX_BODY = 16_000;
export const MAX_FILE_BYTES = 64 * 1024;
export const MAX_METADATA_KEYS = 20;
export const MAX_METADATA_VALUE = 2_000;
export const MAX_REFERENCES = 8;
export const SECRET_REFUSAL = "secret potentiel détecté";

// Commandes composer (Composer.tsx), commandes Telegram (telegram/handlers.ts),
// mots boby, puis préfixes (précédent LibreChat schema/skill.ts).
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  "wo", "search", "clear", "verify", "cost", "test-push",
  "status", "jobs", "resume", "approvals", "budget", "council", "routines", "reset", "help",
  "boby", "skill", "skills", "memory",
]);
export const RESERVED_PREFIXES: readonly string[] = [
  "boby-", "claude-", "anthropic-", "codex-", "gemini-", "kimi-", "cursor-",
];

export interface SkillReferenceInput {
  /** Nom de fichier relatif à `references/`. */
  path: string;
  bytes: number;
}

export interface ValidatedSkill {
  name: string;
  description: string;
  alwaysApply: boolean;
  userInvocable: boolean;
  metadata: Record<string, string | number | boolean>;
  body: string;
  raw: string;
  contentSha256: string;
  references: string[];
  /** Verdict `suspicious` du scan anti-injection : acceptée, mais marquée. */
  flagged: boolean;
  scanReasons: string[];
}

export type ValidationResult =
  | { ok: true; skill: ValidatedSkill }
  | { ok: false; reason: string };

/** Motif de refus du nom, ou null si valide. */
export function validateSkillName(name: unknown, dirName?: string): string | null {
  if (typeof name !== "string") return "name : chaîne attendue";
  if (name.length < 1 || name.length > MAX_NAME) return `name : 1 à ${MAX_NAME} caractères`;
  if (!NAME_RE.test(name)) return "name : minuscules, chiffres et tirets uniquement (^[a-z0-9][a-z0-9-]*$)";
  if (name.includes("--")) return "name : `--` interdit";
  if (name.endsWith("-")) return "name : tiret final interdit";
  if (RESERVED_NAMES.has(name)) return `name : « ${name} » est un nom réservé`;
  const prefix = RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return `name : préfixe réservé « ${prefix} »`;
  if (dirName !== undefined && dirName !== name) return `name : « ${name} » ≠ dossier « ${dirName} »`;
  return null;
}

export function containsSecret(text: string): boolean {
  return containsSecretHeuristic(text) || redact(text).hits > 0;
}

function validateReferences(refs: SkillReferenceInput[]): { ok: true; paths: string[] } | { ok: false; reason: string } {
  if (refs.length > MAX_REFERENCES) return { ok: false, reason: `references : au plus ${MAX_REFERENCES} fichiers` };
  const paths: string[] = [];
  for (const ref of refs) {
    if (ref.path.includes("..") || ref.path.includes("/") || ref.path.includes("\\") || ref.path.includes("\0")) {
      return { ok: false, reason: `référence invalide : ${ref.path}` };
    }
    if (!ref.path.endsWith(".md")) return { ok: false, reason: `référence « ${ref.path} » : seuls les .md sont acceptés` };
    if (ref.bytes > MAX_FILE_BYTES) return { ok: false, reason: `référence « ${ref.path} » : > 64 KiB` };
    paths.push(ref.path);
  }
  return { ok: true, paths };
}

export function validateSkill(
  raw: string,
  opts: { dirName?: string; references?: SkillReferenceInput[] } = {},
): ValidationResult {
  if (Buffer.byteLength(raw, "utf8") > MAX_FILE_BYTES) return { ok: false, reason: "SKILL.md > 64 KiB" };
  // Secret cherché AVANT toute autre analyse : un fichier illisible qui porte
  // une clé ne doit remonter que le message générique.
  if (containsSecret(raw)) return { ok: false, reason: SECRET_REFUSAL };

  const parsed = parseSkillFile(raw);
  if (!parsed.ok) return parsed;
  const fm = parsed.frontmatter;

  const nameError = validateSkillName(fm.name, opts.dirName);
  if (nameError) return { ok: false, reason: nameError };
  const name = fm.name as string;

  if (typeof fm.description !== "string" || fm.description.trim().length === 0) {
    return { ok: false, reason: "description : chaîne non vide requise" };
  }
  if (fm.description.length > MAX_DESCRIPTION) {
    return { ok: false, reason: `description : au plus ${MAX_DESCRIPTION} caractères` };
  }
  if (fm.alwaysApply !== undefined && typeof fm.alwaysApply !== "boolean") {
    return { ok: false, reason: "alwaysApply : booléen attendu" };
  }
  if (fm.userInvocable !== undefined && typeof fm.userInvocable !== "boolean") {
    return { ok: false, reason: "userInvocable : booléen attendu" };
  }

  const metadata: Record<string, string | number | boolean> = {};
  const rawMeta = fm.metadata ?? {};
  const keys = Object.keys(rawMeta);
  if (keys.length > MAX_METADATA_KEYS) return { ok: false, reason: `metadata : au plus ${MAX_METADATA_KEYS} clés` };
  for (const key of keys) {
    const value = rawMeta[key];
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      return { ok: false, reason: `metadata.${key} : valeur scalaire attendue` };
    }
    if (String(value).length > MAX_METADATA_VALUE) {
      return { ok: false, reason: `metadata.${key} : au plus ${MAX_METADATA_VALUE} caractères` };
    }
    metadata[key] = value;
  }

  if (parsed.body.length > MAX_BODY) return { ok: false, reason: "corps : au plus 16 000 caractères" };

  const refs = validateReferences(opts.references ?? []);
  if (!refs.ok) return refs;

  const scan = scanToolOutput(raw);
  if (scan.dangerous) {
    return { ok: false, reason: `contenu refusé : injection détectée (${scan.reasons.join(" ; ")})` };
  }

  return {
    ok: true,
    skill: {
      name,
      description: fm.description.trim(),
      alwaysApply: fm.alwaysApply === true,
      userInvocable: fm.userInvocable !== false,
      metadata,
      body: parsed.body,
      raw,
      contentSha256: createHash("sha256").update(raw).digest("hex"),
      references: refs.paths,
      flagged: scan.flagged,
      scanReasons: scan.reasons,
    },
  };
}
