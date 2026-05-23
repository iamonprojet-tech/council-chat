// PR4 — Project Memory Context Pack.
//
// Construit un bloc texte compact, sourcé, à injecter dans le system/
// developer prompt des connecteurs agent. Cap strict en items et en
// caractères pour éviter de polluer le contexte LLM.
//
// Format (lisible humain + parsable agent) :
//
//   ## Project Memory (boby)
//   Utilise ce contexte comme mémoire projet. Si une info contredit la
//   demande utilisateur la plus récente, signale l'ambiguïté.
//
//   - [memory:abc12345 kind:decision source:manual] Auth via token Keychain
//     content: Auth applicatif via Keychain, jamais en clair.
//
//   - [memory:def67890 kind:gotcha source:patch:patch-id-XYZ] N'utilise pas
//     content: foo() perd les nullable, préférer bar().
//
// Citations internes : `[memory:<short-id> kind:<kind> source:<source_type>:<source_id?>]`.
// Les agents doivent CITER ces ids quand ils s'appuient sur une mémoire.

import {
  listMemoryItems,
  searchMemoryItems,
  touchMemoryItem,
} from "./items.ts";
import type { MemoryItem, MemoryKind } from "../db.ts";

export interface BuildContextPackOptions {
  projectId: string;
  /** Filtre keywords. Si fourni, on fait une search, sinon on liste les
   *  plus récents par updated_at. */
  query?: string;
  /** Cap items (défaut 8). */
  maxItems?: number;
  /** Cap caractères du bloc retourné (défaut 4000 ≈ ~1000 tokens). */
  maxChars?: number;
  /** Si true, touch last_used_at sur chaque item retourné. */
  touch?: boolean;
}

export interface ContextPack {
  /** Le bloc texte à injecter tel quel dans le system prompt. Vide si rien. */
  text: string;
  /** Items qui ont été inclus (ordonnés). */
  items: MemoryItem[];
  /** True si on a tronqué (cap items ou cap chars). */
  truncated: boolean;
}

const DEFAULT_MAX_ITEMS = 8;
const DEFAULT_MAX_CHARS = 4000;

/** Pour ordering : decisions > gotchas > convention > stack > preference > risk > fact > command > todo > summary. */
const KIND_PRIORITY: Record<MemoryKind, number> = {
  decision: 0,
  gotcha: 1,
  convention: 2,
  stack: 3,
  preference: 4,
  risk: 5,
  fact: 6,
  command: 7,
  todo: 8,
  summary: 9,
};

export function buildContextPack(opts: BuildContextPackOptions): ContextPack {
  const maxItems = Math.min(Math.max(opts.maxItems ?? DEFAULT_MAX_ITEMS, 0), 32);
  const maxChars = Math.min(Math.max(opts.maxChars ?? DEFAULT_MAX_CHARS, 0), 32_000);

  if (maxItems === 0 || maxChars === 0) {
    return { text: "", items: [], truncated: false };
  }

  // Récupération : search si query fournie, sinon listing par updated_at desc
  // — déjà filtré aux items active par défaut (cf db.ts).
  const candidates: MemoryItem[] = opts.query && opts.query.trim().length > 0
    ? searchMemoryItems({
        projectId: opts.projectId,
        query: opts.query,
        limit: maxItems * 2, // marge pour ordering
      })
    : listMemoryItems({
        projectId: opts.projectId,
        limit: maxItems * 2,
      });

  // Ordering par kind priority puis updated_at desc
  candidates.sort((a, b) => {
    const pa = KIND_PRIORITY[a.kind] ?? 99;
    const pb = KIND_PRIORITY[b.kind] ?? 99;
    if (pa !== pb) return pa - pb;
    return a.updated_at < b.updated_at ? 1 : -1;
  });

  const lines: string[] = [];
  lines.push("## Project Memory (boby)");
  lines.push("Utilise ce contexte comme mémoire projet. Cite les ids `[memory:<id>]`");
  lines.push("quand tu t'appuies sur une mémoire. Si une info contredit la demande");
  lines.push("utilisateur la plus récente, signale l'ambiguïté.");
  lines.push("");

  const includedItems: MemoryItem[] = [];
  let currentChars = lines.join("\n").length;
  let truncated = false;

  for (const it of candidates) {
    if (includedItems.length >= maxItems) {
      truncated = true;
      break;
    }
    const block = formatItem(it);
    // +1 pour le \n entre blocs
    if (currentChars + block.length + 1 > maxChars) {
      truncated = true;
      break;
    }
    lines.push(block);
    currentChars += block.length + 1;
    includedItems.push(it);
  }

  if (truncated) {
    lines.push("");
    lines.push(`(${candidates.length - includedItems.length} item(s) supplémentaire(s) non inclus — cap atteint.)`);
  }

  if (opts.touch) {
    for (const it of includedItems) touchMemoryItem(it.id);
  }

  return {
    text: includedItems.length === 0 ? "" : lines.join("\n"),
    items: includedItems,
    truncated,
  };
}

function formatItem(it: MemoryItem): string {
  const shortId = it.id.slice(0, 8);
  const src = it.source_id ? `${it.source_type}:${it.source_id}` : it.source_type;
  const conf = it.confidence < 1.0 ? ` conf:${it.confidence.toFixed(2)}` : "";
  // Trim le content à 800 chars max par item pour éviter qu'un seul vide tout le cap.
  const trimmedContent = it.content.length > 800 ? it.content.slice(0, 800) + "…" : it.content;
  return [
    `- [memory:${shortId} kind:${it.kind} source:${src}${conf}] ${it.title}`,
    `  content: ${trimmedContent.replace(/\n+/g, " ")}`,
  ].join("\n");
}
