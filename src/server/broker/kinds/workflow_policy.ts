// Spec 025 §8.2, décision Q3 : un workflow n'est qualifiable qu'en version figée et à dépendances bornées ; jamais un workflow
// qui déploie ni qui utilise des secrets. Lecture textuelle volontairement plus stricte que YAML : en cas de doute, refus.
// La qualification humaine (`broker.github.qualified_workflows`) porte sur l'empreinte du fichier (blob Git, donc son contenu).
import { getSetting } from "../../db.ts";

const PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/, PINNED_IMAGE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

/** Motifs de refus de qualification (T-CI-1) ; tableau vide = qualifiable par un humain. */
export function workflowRefusals(yaml: string): string[] {
  const out = new Set<string>();
  if (/\benvironment\b/i.test(yaml)) out.add("environnement"); // environnement de déploiement
  if (/\bsecrets\b(?!\.GITHUB_TOKEN\b)/i.test(yaml)) out.add("secret"); // y compris `secrets: inherit`
  const lines = readLines(yaml);
  if (lines === null) out.add("syntaxe");
  // Vraie clé racine en lecture exigée ; le mot `write` refusé partout (scalaires pliés, blocs, flux : aucune forme n'y échappe).
  if (lines === null || !readOnlyPermissions(lines) || /\bwrite\b/i.test(yaml)) out.add("permissions");
  // Mots refusés partout, quelle que soit la forme de la clé : images non figées par le blob, jobs dépendants.
  if (/\b(?:container|services)\b/i.test(yaml)) out.add("conteneur");
  if (/\bneeds\b/i.test(yaml)) out.add("needs"); // jobs indépendants : l'ensemble relancé = exactement les jobs en échec
  if (/\bpull_request_target\b/i.test(yaml)) out.add("pull_request_target");
  // Échappements (`\u0065`, ligne coupée entre guillemets), balises, ancres, alias et fusions : clés déguisées, donc refus.
  // Clés explicites (`? clé`) : la clé et sa valeur peuvent être séparées par un commentaire.
  if (/\\[xuUN]|"[^"\n]*\\\n|(?:^|[\s:[,{-])(?:[&*][\w-]|![\w!<]|\?(?:[ \t]|$))|<<\s*:/m.test(yaml)) out.add("syntaxe");
  // Chaque occurrence du mot `uses` doit être une clé simple suivie d'une référence épinglée.
  const pinned = [...yaml.matchAll(/\buses['"]?[ \t]*:[ \t]*['"]?([^\s'"#,}\]]*)/g)].filter(({ 1: ref }) =>
    PINNED_IMAGE.test(ref) || (PINNED_ACTION.test(ref) && !ref.includes("/.github/workflows/"))).length;
  if (pinned !== (yaml.match(/\buses\b/gi)?.length ?? 0)) out.add("dependance_non_epinglee");
  return [...out];
}

type Line = { indent: number; col: number; key: string | null; value: string }; // col : colonne de la clé, sinon du dernier tiret
const ws = (s: string, i: number): number => { while (s[i] === " " || s[i] === "\t") i++; return i; };
const blank = (c: string | undefined): boolean => c === undefined || c === " " || c === "\t";

/** Fin d'une chaîne entre guillemets ouverte en `i`, ou -1 si elle ne se ferme pas sur la ligne. */
function quoted(s: string, i: number): number {
  for (let j = i + 1; j < s.length; j++) {
    if (s[i] === '"' && s[j] === "\\") j++;
    else if (s[j] === s[i]) { if (s[i] === "'" && s[j + 1] === "'") j++; else return j + 1; }
  }
  return -1;
}

/** Fin d'une collection en flux ouverte en `i`, ou -1 si elle ne se ferme pas sur la ligne ou se lit mal (guillemet hors début de
 *  nœud, `:` collé à la suite, commentaire). */
function flow(s: string, i: number): number {
  for (let j = i, depth = 0, start = true; j < s.length; j++) {
    const c = s[j];
    if (c === " " || c === "\t") continue;
    if (c === "#" && blank(s[j - 1])) return -1;
    if (c === '"' || c === "'") { const e = start ? quoted(s, j) : -1; if (e < 0) return -1; j = e - 1; start = false; continue; }
    if (c === ":" && !(blank(s[j + 1]) || ",]}".includes(s[j + 1]))) return -1;
    start = "[{,:".includes(c);
    if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) return j + 1;
  }
  return -1;
}

/** Lecture ligne à ligne selon les règles YAML (constat Codex P1) : tirets, clé et valeur de chaque ligne hors contenu d'un bloc
 *  `|` ou `>`. `null` = sens incertain : guillemets ou flux non fermés en fin de ligne (leur suite pourrait commencer en colonne 0),
 *  second document, directive, indicateur réservé, tabulation d'indentation, indicateur d'indentation de bloc, contenu de bloc
 *  moins indenté que sa première ligne, fin de ligne autre que LF ou CRLF, caractère de contrôle, colonne 0 sans clé ni tiret. */
function readLines(yaml: string): Line[] | null {
  const text = yaml.replace(/\r\n/g, "\n"), out: Line[] = [];
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufffd]/.test(text)) return null;
  let parent = -1, inner = 0, doc = false; // bloc `|` ou `>` en cours : colonne de son parent, puis indentation de son contenu
  for (const line of text.split("\n")) {
    const indent = line.search(/[^ ]|$/);
    if (/^[ \t]*$/.test(line)) continue;
    if (parent >= 0 && indent > parent) { inner ||= indent; if (indent < inner) return null; continue; }
    parent = -1; inner = 0;
    if (line[indent] === "#") continue;
    if (line[indent] === "\t") return null;
    if (out.length === 0 && !doc && /^---[ \t]*$/.test(line)) { doc = true; continue; }
    let pos = indent, col = indent, dash = false, key: string | null = null, value = "";
    while (line[pos] === "-" && blank(line[pos + 1])) { col = pos; dash = true; pos = ws(line, pos + 1); }
    for (;;) { // clé éventuelle, puis valeur
      const c = line[pos] ?? "#", rest = line.slice(pos);
      if (c === "#") break;
      if (c === "|" || c === ">") { if (!/^.[+-]?(?:[ \t]+#.*|[ \t]*)$/.test(rest)) return null; parent = col; value = c; break; }
      if (/^(?:[!&*%@`,\]}]|[-?:](?:[ \t]|$))/.test(rest)) return null;
      const plain = /:(?=[ \t]|$)|[ \t]#/g;
      plain.lastIndex = pos;
      const e = c === '"' || c === "'" ? quoted(line, pos) : c === "[" || c === "{" ? flow(line, pos) : plain.exec(line)?.index ?? line.length;
      if (e < 0) return null;
      const node = line.slice(pos, e).trimEnd(), after = ws(line, e);
      if (key === null && c !== "[" && c !== "{" && line[after] === ":" && blank(line[after + 1])) {
        if (c === '"' && node.includes("\\")) return null;
        key = c === "'" ? node.slice(1, -1).replaceAll("''", "'") : c === '"' ? node.slice(1, -1) : node;
        col = pos; pos = ws(line, after + 1); continue;
      }
      if (after < line.length && line[after] !== "#") return null;
      value = node; break;
    }
    if (!(key !== null && col === 0) && (out.length === 0 || (indent === 0 && !dash))) return null; // racine = table en colonne 0
    out.push({ indent, col, key, value });
  }
  return out;
}

/** Clé racine `permissions` présente, et chaque clé `permissions` de valeur lisible : `read-all` ou table en flux sans ligne de
 *  suite plus indentée (scalaire multiligne), ou table en bloc dont la première ligne est une clé plus indentée. */
function readOnlyPermissions(lines: Line[]): boolean {
  const keys = lines.flatMap((l, i) => (l.key === "permissions" ? [{ l, next: lines[i + 1] }] : []));
  return keys.some(({ l }) => l.col === 0) && keys.every(({ l, next }) => l.value === "read-all" || l.value.startsWith("{")
    ? next === undefined || next.indent <= l.col
    : l.value === "" && next !== undefined && next.indent > l.col && next.key !== null && next.col === next.indent);
}

/** Qualification humaine d'une version exacte : dépôt, chemin et empreinte du fichier. Réglage illisible = rien de qualifié. */
export function isQualified(repoId: number, path: string, blobSha: string): boolean {
  try {
    const list = JSON.parse(getSetting("broker.github.qualified_workflows") ?? "[]") as Array<Record<string, unknown>>;
    return Array.isArray(list) && list.some((q) => q?.repo_id === repoId && q.workflow_path === path && q.workflow_blob_sha === blobSha);
  } catch { return false; }
}
