// Spec 009 — Parseur de frontmatter SKILL.md : sous-ensemble YAML strict, maison.
//
// Pourquoi maison : package.json n'a ni `yaml` ni `gray-matter`, et AGENTS.md
// interdit toute dépendance sans justification. On n'accepte donc QUE :
//   - des scalaires `clé: valeur` (chaîne nue, chaîne quotée, booléen, nombre, null) ;
//   - des listes en ligne `[a, b]` de scalaires ;
//   - UN niveau d'imbrication, uniquement sous `metadata:` (clés indentées).
// Tout le reste (blocs `>` / `|`, listes `- item`, objets `{}`, imbrication plus
// profonde, document non fermé, clé dupliquée) ⇒ `invalid` avec le motif.
//
// Le parseur produit des DONNÉES : il ne décide rien (validate.ts tranche) et
// n'interprète jamais une clé inconnue (conservée telle quelle dans `extra`).
// Pas de commentaire en fin de ligne : un `#` dans une valeur nue en fait partie.

export interface SkillFrontmatter {
  name?: unknown;
  description?: unknown;
  alwaysApply?: unknown;
  userInvocable?: unknown;
  metadata?: Record<string, unknown>;
  license?: unknown;
  compatibility?: unknown;
  /** Clés inconnues : conservées telles quelles, jamais interprétées. */
  extra: Record<string, unknown>;
}

export type ParseResult =
  | { ok: true; frontmatter: SkillFrontmatter; body: string }
  | { ok: false; reason: string };

const KNOWN_KEYS = new Set([
  "name", "description", "alwaysApply", "userInvocable", "metadata", "license", "compatibility",
]);
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;

type Scalar = string | number | boolean | null;
type ScalarResult = { ok: true; value: Scalar } | { ok: false; reason: string };

function unquote(raw: string, quote: '"' | "'"): ScalarResult {
  if (raw.length < 2 || !raw.endsWith(quote)) {
    return { ok: false, reason: "chaîne quotée non refermée" };
  }
  const inner = raw.slice(1, -1);
  if (quote === "'") return { ok: true, value: inner.replaceAll("''", "'") };
  return { ok: true, value: inner.replace(/\\(["\\])/g, "$1") };
}

function parseScalar(raw: string): ScalarResult {
  const v = raw.trim();
  if (v.length === 0) return { ok: false, reason: "valeur vide" };
  if (v.startsWith('"')) return unquote(v, '"');
  if (v.startsWith("'")) return unquote(v, "'");
  if (v.startsWith(">") || v.startsWith("|")) {
    return { ok: false, reason: "bloc multi-ligne (`>` / `|`) non supporté" };
  }
  if (v.startsWith("{")) return { ok: false, reason: "objet en ligne non supporté" };
  if (v.startsWith("[")) return { ok: false, reason: "liste imbriquée non supportée" };
  if (v === "true") return { ok: true, value: true };
  if (v === "false") return { ok: true, value: false };
  if (v === "null" || v === "~") return { ok: true, value: null };
  if (NUMBER_RE.test(v)) return { ok: true, value: Number(v) };
  return { ok: true, value: v };
}

type ValueResult = { ok: true; value: Scalar | Scalar[] } | { ok: false; reason: string };

function parseValue(raw: string): ValueResult {
  const v = raw.trim();
  if (v.startsWith("[")) {
    if (!v.endsWith("]")) return { ok: false, reason: "liste en ligne non refermée" };
    const inner = v.slice(1, -1).trim();
    if (inner.length === 0) return { ok: true, value: [] };
    const items: Scalar[] = [];
    for (const part of inner.split(",")) {
      const s = parseScalar(part);
      if (!s.ok) return { ok: false, reason: `liste : ${s.reason}` };
      items.push(s.value);
    }
    return { ok: true, value: items };
  }
  return parseScalar(v);
}

function splitKeyValue(line: string): { key: string; rest: string } | null {
  const idx = line.indexOf(":");
  if (idx <= 0) return null;
  return { key: line.slice(0, idx).trim(), rest: line.slice(idx + 1) };
}

export function parseSkillFile(raw: string): ParseResult {
  const lines = raw.split(/\r?\n/);
  if (lines[0] !== "---") return { ok: false, reason: "frontmatter absent (le fichier doit commencer par `---`)" };

  const top: Record<string, unknown> = {};
  let metadata: Record<string, unknown> | undefined;
  let inMetadata = false;
  // Fermeture cherchée d'abord : un document non fermé est signalé comme tel,
  // pas comme « ligne invalide » sur la première ligne du corps.
  const closed = lines.indexOf("---", 1);
  if (closed < 0) return { ok: false, reason: "frontmatter non fermé (`---` final manquant)" };

  for (let i = 1; i < closed; i++) {
    const line = lines[i]!;
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;

    if (/^\s/.test(line)) {
      // Ligne imbriquée : autorisée uniquement directement sous `metadata:`.
      if (!inMetadata || metadata === undefined) {
        return { ok: false, reason: `imbrication interdite hors metadata (ligne ${i + 1})` };
      }
      if (!/^ {1,8}\S/.test(line) || line.trimStart().startsWith("-")) {
        return { ok: false, reason: `imbrication > 1 niveau ou liste en bloc sous metadata (ligne ${i + 1})` };
      }
      const kv = splitKeyValue(line.trim());
      if (!kv) return { ok: false, reason: `ligne invalide sous metadata (ligne ${i + 1})` };
      if (!KEY_RE.test(kv.key)) return { ok: false, reason: `clé invalide sous metadata : ${kv.key}` };
      if (kv.key in metadata) return { ok: false, reason: `clé dupliquée sous metadata : ${kv.key}` };
      if (kv.rest.trim().length === 0) {
        return { ok: false, reason: `imbrication > 1 niveau sous metadata.${kv.key}` };
      }
      const value = parseScalar(kv.rest);
      if (!value.ok) return { ok: false, reason: `metadata.${kv.key} : ${value.reason}` };
      metadata[kv.key] = value.value;
      continue;
    }

    inMetadata = false;
    if (line.startsWith("-")) return { ok: false, reason: `liste en bloc non supportée (ligne ${i + 1})` };
    const kv = splitKeyValue(line);
    if (!kv) return { ok: false, reason: `ligne invalide (ligne ${i + 1})` };
    if (!KEY_RE.test(kv.key)) return { ok: false, reason: `clé invalide : ${kv.key}` };
    if (kv.key in top || (kv.key === "metadata" && metadata !== undefined)) {
      return { ok: false, reason: `clé dupliquée : ${kv.key}` };
    }
    if (kv.key === "metadata") {
      if (kv.rest.trim().length > 0) {
        return { ok: false, reason: "metadata : objet en ligne non supporté (une clé par ligne indentée)" };
      }
      metadata = {};
      inMetadata = true;
      continue;
    }
    if (kv.rest.trim().length === 0) {
      return { ok: false, reason: `valeur vide pour ${kv.key} (imbrication interdite hors metadata)` };
    }
    const value = parseValue(kv.rest);
    if (!value.ok) return { ok: false, reason: `${kv.key} : ${value.reason}` };
    top[kv.key] = value.value;
  }

  const body = lines.slice(closed + 1).join("\n").trim();
  if (body.length === 0) return { ok: false, reason: "corps vide" };

  const frontmatter: SkillFrontmatter = { extra: {} };
  for (const [key, value] of Object.entries(top)) {
    if (KNOWN_KEYS.has(key)) (frontmatter as unknown as Record<string, unknown>)[key] = value;
    else frontmatter.extra[key] = value;
  }
  if (metadata !== undefined) frontmatter.metadata = metadata;
  return { ok: true, frontmatter, body };
}
