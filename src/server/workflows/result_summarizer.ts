// Hardening 28-mai — Summarizer des tool results avant injection au 2nd round LLM.
//
// Problème : un GMAIL_FETCH_EMAILS retourne ~175KB JSON par email à cause du
// `messageText` HTML/CSS. Si on slice(0, 8000) avant de passer au LLM, on
// coupe avant les fields utiles (subject/sender/date/labelIds qui viennent
// après le HTML dans la sérialisation JSON). Résultat : le LLM voit que du
// CSS et ne peut pas formater une réponse utile à Bibi.
//
// Fix : extraire les fields signifiants par tool_id, dropper le bruit (HTML,
// inline styles, payload encodings). Token budget réduit ×30 sur Gmail.

interface AnyResult { [k: string]: unknown }

/** Extrait les fields utiles selon le tool_id. Fallback : raw result tronqué. */
export function summarizeToolResult(tool_id: string, result: unknown): unknown {
  if (result === null || result === undefined) return null;

  // Composio MCP retourne { content: [{ type: "text", text: "<json string>" }] }
  // → on parse le text inner pour accéder aux champs business.
  const unwrapped = unwrapMcpContent(result);

  if (tool_id.startsWith("gmail.")) {
    return summarizeGmail(tool_id, unwrapped);
  }
  if (tool_id.startsWith("github.")) {
    return summarizeGithub(tool_id, unwrapped);
  }
  if (tool_id.startsWith("tavily.") || tool_id === "perplexity.search") {
    return summarizeSearch(unwrapped);
  }
  if (tool_id.startsWith("sandbox.")) {
    return summarizeSandbox(unwrapped);
  }
  // Fallback : raw result, tronqué à 2KB pour éviter explosion contexte.
  const raw = JSON.stringify(unwrapped);
  return raw.length > 2000 ? raw.slice(0, 2000) + "…[truncated]" : unwrapped;
}

function unwrapMcpContent(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return result;
  const r = result as AnyResult;
  // Pattern Composio MCP : { content: [{ type, text }] }
  if (Array.isArray(r.content) && r.content[0]) {
    const first = r.content[0] as AnyResult;
    if (typeof first.text === "string") {
      try { return JSON.parse(first.text); } catch { return first.text; }
    }
  }
  return result;
}

function summarizeGmail(tool_id: string, payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const p = payload as AnyResult;
  const data = (p.data ?? p) as AnyResult;
  if (Array.isArray(data.messages)) {
    return {
      count: data.messages.length,
      messages: data.messages.slice(0, 10).map((m: unknown) => extractGmailFields(m)),
    };
  }
  // Single message
  if (data.messageId || (p as AnyResult).messageId) {
    return extractGmailFields(data.messageId ? data : p);
  }
  // Liste de labels / threads simple
  return data;
}

function extractGmailFields(m: unknown): AnyResult {
  if (typeof m !== "object" || m === null) return {} as AnyResult;
  const msg = m as AnyResult;
  const out: AnyResult = {};
  // Champs structurés primaires
  if (typeof msg.messageId === "string") out.messageId = msg.messageId;
  if (typeof msg.subject === "string") out.subject = msg.subject;
  if (typeof msg.sender === "string") out.from = msg.sender;
  if (typeof msg.to === "string") out.to = msg.to;
  if (typeof msg.date === "string") out.date = msg.date;
  if (typeof msg.internalDate === "string") out.internalDate = msg.internalDate;
  if (Array.isArray(msg.labelIds)) out.labels = msg.labelIds;
  if (typeof msg.threadId === "string") out.threadId = msg.threadId;
  if (typeof msg.display_url === "string") out.url = msg.display_url;
  // Extrait court du body si présent (200 chars de text plain, sans HTML)
  if (typeof msg.preview === "string") {
    out.preview = msg.preview.slice(0, 200);
  } else if (typeof msg.messageText === "string") {
    // Strip HTML grossièrement pour preview
    const stripped = msg.messageText
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    out.preview = stripped.slice(0, 200);
  }
  return out;
}

function summarizeGithub(_tool_id: string, payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const p = payload as AnyResult;
  const data = (p.data ?? p) as AnyResult;
  // Pour les repos / issues / PRs : garder name/title/state/url + ignore le body verbose
  const compact: AnyResult = {};
  for (const key of ["name", "full_name", "title", "state", "number", "html_url", "url", "created_at", "updated_at", "user"]) {
    if (data[key] !== undefined) compact[key] = data[key];
  }
  if (Array.isArray(data.items)) {
    compact.items = data.items.slice(0, 20).map((i: unknown) => {
      if (typeof i !== "object" || i === null) return i;
      const item = i as AnyResult;
      const c: AnyResult = {};
      for (const key of ["name", "full_name", "title", "state", "number", "html_url"]) {
        if (item[key] !== undefined) c[key] = item[key];
      }
      return c;
    });
  }
  return Object.keys(compact).length > 0 ? compact : data;
}

function summarizeSearch(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const p = payload as AnyResult;
  if (Array.isArray(p.results)) {
    return {
      count: p.results.length,
      results: p.results.slice(0, 5).map((r: unknown) => {
        if (typeof r !== "object" || r === null) return r;
        const item = r as AnyResult;
        return {
          title: item.title,
          url: item.url,
          snippet: typeof item.content === "string" ? item.content.slice(0, 300) : item.snippet,
        };
      }),
    };
  }
  return p;
}

function summarizeSandbox(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const p = payload as AnyResult;
  return {
    stdout: typeof p.stdout === "string" ? p.stdout.slice(0, 2000) : p.stdout,
    stderr: typeof p.stderr === "string" ? p.stderr.slice(0, 1000) : p.stderr,
    exit_code: p.exit_code,
  };
}
