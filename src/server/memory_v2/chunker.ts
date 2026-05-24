// PR-MEM-V2 — Découpage de fichiers en chunks ~800 chars (overlap 100).
//
// Stratégies :
//   - markdown : split par heading (## / ###), puis tronque les blocks trop longs
//   - code : split par fonction/classe approximative (lignes vides + déclarations)
//   - texte plat : sliding window sur paragraphes
//   - git commit / message : 1 chunk = 1 commit / message complet
//
// Pas de tokenizer LLM ici (volontaire) : on raisonne en caractères pour
// rester déterministe et zéro dépendance.

const TARGET_CHARS = 800;
const OVERLAP_CHARS = 100;
const MAX_CHARS = 2000;

export interface Chunk {
  title: string;
  content: string;
  byte_offset: number;
  byte_length: number;
}

/** Détecte l'extension et choisit la stratégie de split appropriée. */
export function chunkFile(path: string, text: string): Chunk[] {
  const lower = path.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) {
    return chunkMarkdown(text);
  }
  if (
    lower.endsWith(".ts") || lower.endsWith(".tsx") ||
    lower.endsWith(".js") || lower.endsWith(".jsx") ||
    lower.endsWith(".py") || lower.endsWith(".sh") ||
    lower.endsWith(".rs") || lower.endsWith(".go")
  ) {
    return chunkCode(text);
  }
  if (lower.endsWith(".yaml") || lower.endsWith(".yml") || lower.endsWith(".json")) {
    return chunkConfig(text);
  }
  return chunkPlain(text);
}

/** Markdown — un chunk par section heading (##/###), tronqué si > MAX_CHARS. */
export function chunkMarkdown(text: string): Chunk[] {
  if (text.trim().length === 0) return [];
  const lines = text.split(/\r?\n/);
  const out: Chunk[] = [];
  let cur: string[] = [];
  let curTitle = "";
  let offset = 0;
  let curOffset = 0;

  const flush = () => {
    if (cur.length === 0) return;
    const joined = cur.join("\n").trim();
    if (joined.length === 0) {
      cur = [];
      return;
    }
    if (joined.length <= MAX_CHARS) {
      out.push({
        title: curTitle || joined.slice(0, 80).split("\n")[0]!,
        content: joined,
        byte_offset: curOffset,
        byte_length: joined.length,
      });
    } else {
      // Section trop longue → re-split en plain
      const subs = chunkPlain(joined);
      for (const s of subs) {
        out.push({
          title: curTitle ? `${curTitle} (suite)` : s.title,
          content: s.content,
          byte_offset: curOffset + s.byte_offset,
          byte_length: s.byte_length,
        });
      }
    }
    cur = [];
  };

  for (const line of lines) {
    if (/^#{1,3}\s+/.test(line) && cur.length > 0) {
      flush();
      curOffset = offset;
      curTitle = line.replace(/^#+\s+/, "").slice(0, 120);
    } else if (/^#{1,3}\s+/.test(line)) {
      curOffset = offset;
      curTitle = line.replace(/^#+\s+/, "").slice(0, 120);
    }
    cur.push(line);
    offset += line.length + 1; // +1 for \n
  }
  flush();
  return out;
}

/** Code — split par bloc (fonction/class/lignes vides). */
export function chunkCode(text: string): Chunk[] {
  if (text.trim().length === 0) return [];
  const lines = text.split(/\r?\n/);
  const out: Chunk[] = [];
  let cur: string[] = [];
  let curTitle = "";
  let offset = 0;
  let curOffset = 0;
  let curLength = 0;

  const flush = () => {
    if (cur.length === 0) return;
    const joined = cur.join("\n").trim();
    if (joined.length === 0) {
      cur = [];
      curLength = 0;
      return;
    }
    out.push({
      title: curTitle || joined.split("\n")[0]!.slice(0, 80),
      content: joined.length > MAX_CHARS ? joined.slice(0, MAX_CHARS) : joined,
      byte_offset: curOffset,
      byte_length: Math.min(joined.length, MAX_CHARS),
    });
    cur = [];
    curLength = 0;
  };

  for (const line of lines) {
    const m = line.match(
      /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|def|fn)\s+(\w+)/,
    );
    if (m && curLength >= TARGET_CHARS) {
      flush();
      curOffset = offset;
      curTitle = m[1] ?? "";
    } else if (m && !curTitle) {
      curTitle = m[1] ?? "";
      curOffset = offset;
    }
    cur.push(line);
    curLength += line.length + 1;
    offset += line.length + 1;
    if (curLength >= MAX_CHARS) {
      flush();
      curOffset = offset;
      curTitle = "";
    }
  }
  flush();
  return out;
}

/** Config — un seul chunk si petit, plain split sinon. */
export function chunkConfig(text: string): Chunk[] {
  if (text.trim().length === 0) return [];
  if (text.length <= MAX_CHARS) {
    return [{ title: "config", content: text, byte_offset: 0, byte_length: text.length }];
  }
  return chunkPlain(text);
}

/** Plain — sliding window par paragraphes, overlap léger. */
export function chunkPlain(text: string): Chunk[] {
  if (text.trim().length === 0) return [];
  const paras = text.split(/\n\n+/);
  const out: Chunk[] = [];
  let cur = "";
  let curOffset = 0;
  let offset = 0;

  for (const p of paras) {
    if (cur.length + p.length + 2 > TARGET_CHARS && cur.length > 0) {
      out.push({
        title: cur.split("\n")[0]!.slice(0, 80),
        content: cur.trim(),
        byte_offset: curOffset,
        byte_length: cur.length,
      });
      // overlap : on garde la fin du chunk précédent
      const tail = cur.slice(Math.max(0, cur.length - OVERLAP_CHARS));
      cur = tail + "\n\n" + p;
      curOffset = offset - tail.length;
    } else {
      cur = cur.length === 0 ? p : cur + "\n\n" + p;
      if (cur === p) curOffset = offset;
    }
    offset += p.length + 2;
    if (cur.length >= MAX_CHARS) {
      out.push({
        title: cur.split("\n")[0]!.slice(0, 80),
        content: cur.trim().slice(0, MAX_CHARS),
        byte_offset: curOffset,
        byte_length: Math.min(cur.length, MAX_CHARS),
      });
      cur = "";
      curOffset = offset;
    }
  }
  if (cur.trim().length > 0) {
    out.push({
      title: cur.split("\n")[0]!.slice(0, 80),
      content: cur.trim(),
      byte_offset: curOffset,
      byte_length: cur.length,
    });
  }
  return out;
}

/** Commit Git — un chunk = un commit (subject + body + métadonnées). */
export function chunkCommit(args: {
  hash: string;
  author: string;
  date: string;
  subject: string;
  body: string;
}): Chunk {
  const content = [
    `commit ${args.hash}`,
    `Author: ${args.author}`,
    `Date: ${args.date}`,
    ``,
    args.subject,
    ``,
    args.body,
  ].join("\n").trim();
  return {
    title: args.subject.slice(0, 120) || args.hash.slice(0, 8),
    content: content.length > MAX_CHARS ? content.slice(0, MAX_CHARS) : content,
    byte_offset: 0,
    byte_length: Math.min(content.length, MAX_CHARS),
  };
}

/** Message conv — un chunk = un message (si ≥ 200 chars). */
export function chunkMessage(args: {
  conv_id: string;
  msg_id: string;
  author: string;
  content: string;
}): Chunk | null {
  if (args.content.trim().length < 200) return null;
  const truncated = args.content.length > MAX_CHARS
    ? args.content.slice(0, MAX_CHARS)
    : args.content;
  return {
    title: `${args.author}: ${args.content.slice(0, 80).replace(/\s+/g, " ")}`,
    content: truncated,
    byte_offset: 0,
    byte_length: truncated.length,
  };
}
