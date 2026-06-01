// Parser de covenant. Entrée UNTRUSTED (fichier utilisateur) → on valide tout,
// on rejette ce qui sort de la grammaire (pas de parser YAML générique :
// sous-ensemble strict, zéro dépendance, surface d'attaque minimale).
//
// Grammaire supportée (v0) :
//
//   version: 1
//   covenant: <kebab-case>
//   locks:
//     - kind: path
//       path: <chemin relatif>
//       mode: ro
//       revoke: ceremony | never
//
// Commentaires `#` et lignes vides ignorés. Toute clé/valeur inconnue → erreur.

import type { Covenant, Invariant, LockMode, RevokePolicy } from "./types.ts";

const VALID_MODES: ReadonlySet<string> = new Set<LockMode>(["ro"]);
const VALID_REVOKE: ReadonlySet<string> = new Set<RevokePolicy>(["ceremony", "never"]);

/** Erreur de covenant invalide — message exploitable par l'UI. */
export class CovenantError extends Error {
  constructor(message: string) {
    super(`covenant invalide : ${message}`);
    this.name = "CovenantError";
  }
}

function stripComment(line: string): string {
  // `#` hors d'une valeur quotée — v0 ne supporte pas les `#` littéraux en valeur.
  const i = line.indexOf("#");
  return i === -1 ? line : line.slice(0, i);
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.at(-1) === '"') || (t[0] === "'" && t.at(-1) === "'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Parse + valide un covenant depuis sa source texte (sous-ensemble YAML).
 * Lève CovenantError sur toute déviation de la grammaire.
 */
export function parseCovenant(source: string): Covenant {
  if (typeof source !== "string" || source.trim() === "") {
    throw new CovenantError("source vide");
  }

  let version: number | null = null;
  let name: string | null = null;
  const locks: Invariant[] = [];
  let inLocks = false;
  let current: Partial<Invariant> & { _started?: boolean } | null = null;

  const flushCurrent = () => {
    if (current && current._started) {
      locks.push(finalizeLock(current));
    }
    current = null;
  };

  const rawLines = source.split("\n");
  for (let n = 0; n < rawLines.length; n++) {
    const raw = stripComment(rawLines[n]).replace(/\s+$/, "");
    if (raw.trim() === "") continue;

    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();

    // --- Clés top-level (indent 0) ---
    if (indent === 0) {
      flushCurrent();
      inLocks = false;
      const [k, ...rest] = line.split(":");
      const key = k.trim();
      const val = unquote(rest.join(":"));
      if (key === "version") {
        version = Number(val);
        if (version !== 1) throw new CovenantError(`version non supportée (attendu 1) ligne ${n + 1}`);
      } else if (key === "covenant") {
        name = val;
      } else if (key === "locks") {
        if (val !== "") throw new CovenantError(`'locks:' doit être suivi d'une liste, ligne ${n + 1}`);
        inLocks = true;
      } else {
        throw new CovenantError(`clé top-level inconnue '${key}' ligne ${n + 1}`);
      }
      continue;
    }

    // --- Items de la liste locks ---
    if (!inLocks) throw new CovenantError(`indentation inattendue ligne ${n + 1}`);

    if (line.startsWith("- ")) {
      // Début d'un nouvel item.
      flushCurrent();
      current = { _started: true };
      const inner = line.slice(2).trim();
      applyKV(current, inner, n + 1);
    } else {
      // Clé supplémentaire de l'item courant.
      if (!current) throw new CovenantError(`clé d'item sans '- ' ligne ${n + 1}`);
      applyKV(current, line, n + 1);
    }
  }
  flushCurrent();

  if (version !== 1) throw new CovenantError("champ 'version: 1' manquant");
  if (!name) throw new CovenantError("champ 'covenant:' manquant");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new CovenantError(`nom '${name}' non kebab-case`);
  }
  if (locks.length === 0) throw new CovenantError("aucun invariant ('locks:' vide)");

  return { version: 1, covenant: name, locks };
}

function applyKV(item: Record<string, unknown>, kv: string, lineNo: number): void {
  const idx = kv.indexOf(":");
  if (idx === -1) throw new CovenantError(`'clé: valeur' attendu ligne ${lineNo} ('${kv}')`);
  const key = kv.slice(0, idx).trim();
  const val = unquote(kv.slice(idx + 1));
  if (!["kind", "path", "mode", "revoke"].includes(key)) {
    throw new CovenantError(`clé d'invariant inconnue '${key}' ligne ${lineNo}`);
  }
  item[key] = val;
}

function finalizeLock(item: Record<string, unknown>): Invariant {
  const kind = item.kind;
  if (kind !== "path") {
    throw new CovenantError(`kind '${String(kind)}' non supporté (v0 : 'path')`);
  }
  const p = item.path;
  if (typeof p !== "string" || p === "") throw new CovenantError("invariant path : 'path' manquant");
  // Sécurité : chemin relatif, contenu dans le workspace, pas d'échappement.
  if (p.startsWith("/")) throw new CovenantError(`path '${p}' doit être relatif`);
  if (p.split("/").some((seg) => seg === "..")) throw new CovenantError(`path '${p}' contient '..'`);

  const mode = item.mode;
  if (typeof mode !== "string" || !VALID_MODES.has(mode)) {
    throw new CovenantError(`mode '${String(mode)}' invalide (v0 : 'ro')`);
  }
  const revoke = item.revoke;
  if (typeof revoke !== "string" || !VALID_REVOKE.has(revoke)) {
    throw new CovenantError(`revoke '${String(revoke)}' invalide ('ceremony' | 'never')`);
  }
  return { kind: "path", path: p, mode: mode as LockMode, revoke: revoke as RevokePolicy };
}
