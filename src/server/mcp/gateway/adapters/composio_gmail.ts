// Session nuit 28-mai — Composio Gmail adapter.
//
// Pattern aligné sur composio_github.ts : Composio héberge un serveur MCP
// qui expose les tools Gmail (send, list, search, draft) avec OAuth déjà
// géré côté Composio. boby parle JSON-RPC HTTP à l'URL `COMPOSIO_GMAIL_MCP_URL`.
//
// Dette tech reconnue : la logique JSON-RPC + résolution config dupliquée
// avec composio_github.ts. Refactor commune (`_composio_mcp_core.ts`) à
// faire en PR follow-up — sans casser les tests existants composio_github.
//
// === Scope mapping (3 niveaux pour Gmail) ===
//
//   - gmail:read   : list_emails, fetch_message, search, list_threads
//   - gmail:write  : send_email, create_draft, reply_to_thread, modify_labels
//   - gmail:admin  : delete_message, trash_message — DEFAULT DENY même avec
//                    scope (ceinture+bretelles), nécessite per-call ack futur.
//
// IMPORTANT : safety hook reste en amont via gateway. Cet adapter ne réplique
// pas les checks de safety, sauf l'admin-deny qui est un hard-coded refusal.

import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";
import { validateComposioMcpUrl } from "./composio_security.ts";

const DEFAULT_TIMEOUT_MS = 15_000;

const ADMIN_DENIED_TOOLS = new Set([
  "GMAIL_DELETE_MESSAGE",
  "GMAIL_DELETE_THREAD",
  "GMAIL_TRASH_MESSAGE",
  "GMAIL_TRASH_THREAD",
  "GMAIL_DELETE_LABEL",
]);

const READ_TOOLS = new Set([
  "GMAIL_FETCH_EMAILS",
  "GMAIL_LIST_EMAILS",
  "GMAIL_FETCH_MESSAGE_BY_ID",
  "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
  "GMAIL_LIST_THREADS",
  "GMAIL_GET_THREAD",
  "GMAIL_SEARCH_EMAILS",
  "GMAIL_GET_PROFILE",
  "GMAIL_LIST_LABELS",
  "GMAIL_GET_ATTACHMENT",
]);

const WRITE_TOOLS = new Set([
  "GMAIL_SEND_EMAIL",
  "GMAIL_CREATE_EMAIL_DRAFT",
  "GMAIL_SEND_DRAFT",
  "GMAIL_REPLY_TO_THREAD",
  "GMAIL_REPLY_TO_EMAIL",
  "GMAIL_MODIFY_THREAD_LABELS",
  "GMAIL_MODIFY_MESSAGE_LABELS",
  "GMAIL_CREATE_LABEL",
  "GMAIL_FORWARD_MESSAGE",
]);

function isAdminTool(remoteName: string): boolean {
  const upper = remoteName.toUpperCase();
  if (ADMIN_DENIED_TOOLS.has(upper)) return true;
  return upper.split("_").some((token) => ["DELETE", "TRASH", "PURGE"].includes(token));
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface ToolListItem {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

interface ToolsListResult { tools: ToolListItem[] }

interface ToolsCallResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  [k: string]: unknown;
}

// Composio n'expose PAS de tool "search" dédié : la recherche par requête
// Gmail (from:x, is:unread, …) passe par GMAIL_FETCH_EMAILS avec `query`.
// Mais les 10 LLMs du council hallucinent spontanément GMAIL_SEARCH_EMAILS
// (nom le plus évident) → le gateway répond "unknown tool for server gmail"
// car le tool n'est pas dans le listing live Composio. On l'expose donc
// comme ALIAS synthétique vers GMAIL_FETCH_EMAILS et on le traduit à l'appel.
const TOOL_ALIASES: Record<string, string> = {
  GMAIL_SEARCH_EMAILS: "GMAIL_FETCH_EMAILS",
};

/** Nom Composio réel pour un outil éventuellement aliasé. */
function resolveAlias(remoteName: string): string {
  return TOOL_ALIASES[remoteName.toUpperCase()] ?? remoteName;
}

/**
 * Ajoute les alias synthétiques dont la cible existe dans `specs`, sans
 * dupliquer ceux déjà présents. Permet à findTool() (gateway) de valider
 * GMAIL_SEARCH_EMAILS même quand le listing live ne le contient pas.
 */
function withAliases(specs: ToolSpec[]): ToolSpec[] {
  const present = new Set(specs.map((s) => s.name));
  const extra: ToolSpec[] = [];
  for (const [alias, target] of Object.entries(TOOL_ALIASES)) {
    const aliasName = `gmail.${alias}`;
    const targetName = `gmail.${target}`;
    if (present.has(aliasName)) continue;
    const tgt = specs.find((s) => s.name === targetName);
    if (!tgt) continue;
    extra.push({
      name: aliasName,
      description: `(alias → ${target}) ${tgt.description}`.slice(0, 240),
      requiredScopes: tgt.requiredScopes,
    });
  }
  return extra.length > 0 ? [...specs, ...extra] : specs;
}

/**
 * Normalise les args lors de la traduction d'un alias vers sa cible Composio.
 * GMAIL_SEARCH_EMAILS(q|query) → GMAIL_FETCH_EMAILS(query) : les LLMs envoient
 * `q` ou `query` indifféremment, Composio FETCH_EMAILS attend `query`.
 */
function normalizeAliasArgs(srcUpper: string, args: Record<string, unknown>): Record<string, unknown> {
  if (srcUpper === "GMAIL_SEARCH_EMAILS") {
    const out = { ...args };
    if (out.query == null && typeof out.q === "string") out.query = out.q;
    delete out.q;
    return out;
  }
  return args;
}

function scopesForTool(remoteName: string): string[] {
  const upper = remoteName.toUpperCase();
  if (isAdminTool(upper)) return ["gmail:admin"];
  if (READ_TOOLS.has(upper)) return ["gmail:read"];
  if (WRITE_TOOLS.has(upper)) return ["gmail:read", "gmail:write"];
  // Fallback heuristique sur tokens du nom : DELETE/TRASH → admin,
  // SEND/CREATE/MODIFY/REPLY/FORWARD → write, sinon read.
  const tokens = upper.split("_");
  if (tokens.some((t) => ["SEND", "CREATE", "MODIFY", "REPLY", "FORWARD", "UPDATE", "MOVE"].includes(t))) {
    return ["gmail:read", "gmail:write"];
  }
  return ["gmail:read"];
}

export class ComposioGmailAdapter implements ToolAdapter {
  readonly id = "gmail" as const;
  private connected = false;
  private url: string | null = null;
  private apiKey: string | null = null;
  private nextId = 1;
  private toolsCache: ToolSpec[] = [];

  private resolveConfig(): { url: string | null; apiKey: string | null } {
    const rawUrl = process.env.COMPOSIO_GMAIL_MCP_URL ?? null;
    if (!rawUrl) return { url: null, apiKey: null };
    // Composio v3 exige user_id OU connected_account_id en query string.
    const u = new URL(validateComposioMcpUrl(rawUrl));
    const hasUser = u.searchParams.has("user_id") || u.searchParams.has("connected_account_id");
    if (!hasUser) {
      const userId = process.env.COMPOSIO_GMAIL_USER_ID;
      const accId = process.env.COMPOSIO_GMAIL_CONNECTED_ACCOUNT_ID;
      if (accId) u.searchParams.set("connected_account_id", accId);
      else if (userId) u.searchParams.set("user_id", userId);
    }
    return {
      url: u.toString(),
      apiKey: process.env.COMPOSIO_API_KEY ?? null,
    };
  }

  isConnected(): boolean { return this.connected; }

  private async post(method: string, params?: unknown): Promise<JsonRpcResponse> {
    if (!this.url) throw new Error("composio gmail url not set");
    const req: JsonRpcRequest = { jsonrpc: "2.0", id: this.nextId++, method, params };
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
      };
      if (this.apiKey) headers["x-api-key"] = this.apiKey;
      const res = await fetch(this.url, {
        method: "POST",
        redirect: "error",
        headers,
        body: JSON.stringify(req),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`composio HTTP ${res.status}`);
      }
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/event-stream")) {
        const text = await res.text();
        const match = text.match(/data:\s*(\{[\s\S]*?\})\s*(?:\n\n|$)/);
        if (!match) throw new Error("composio SSE: no data event found");
        return JSON.parse(match[1]) as JsonRpcResponse;
      }
      return await res.json() as JsonRpcResponse;
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(t);
    }
  }

  private mapToolToSpec(t: ToolListItem): ToolSpec {
    return {
      name: `gmail.${t.name}`,
      description: (t.description ?? "").slice(0, 240),
      requiredScopes: scopesForTool(t.name),
    };
  }

  private fail(error: string): { ok: false; error: string } {
    this.connected = false;
    this.url = null;
    this.apiKey = null;
    this.toolsCache = [];
    return { ok: false, error };
  }

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    await this.dispose();
    let cfg: { url: string | null; apiKey: string | null };
    try {
      cfg = this.resolveConfig();
    } catch (err) {
      return this.fail(`invalid COMPOSIO_GMAIL_MCP_URL: ${(err as Error).message}`);
    }
    if (!cfg.url) {
      return this.fail("COMPOSIO_GMAIL_MCP_URL missing in environment");
    }
    this.url = cfg.url;
    this.apiKey = cfg.apiKey;

    try {
      const init = await this.post("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "boby-mcp-gateway", version: "0.95.0" },
      });
      if (init.error) {
        return this.fail(`initialize failed: ${init.error.message}`);
      }
      // Notification "initialized" (best effort, ignore failure).
      // Timeout court (5s) pour éviter de bloquer connect() si Composio
      // server est lent — trouvé par Gemini lors du triple-audit P5.
      try {
        const notifController = new AbortController();
        const notifTimer = setTimeout(() => notifController.abort(), 5000);
        try {
          await fetch(this.url, {
            method: "POST",
            redirect: "error",
            headers: { "content-type": "application/json", ...(this.apiKey ? { "x-api-key": this.apiKey } : {}) },
            body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
            signal: notifController.signal,
          });
        } finally {
          clearTimeout(notifTimer);
        }
      } catch { /* tolérant : best-effort, ignore failure (timeout inclus) */ }

      const listResp = await this.post("tools/list");
      if (listResp.error) {
        return this.fail(`tools/list failed: ${listResp.error.message}`);
      }
      const result = listResp.result as ToolsListResult | undefined;
      if (!Array.isArray(result?.tools)) return this.fail("tools/list failed: malformed tools array");
      const safeTools = result.tools
        .filter((tool) => typeof tool?.name === "string" && tool.name.trim().length > 0)
        .filter((tool) => !isAdminTool(tool.name))
        .map((tool) => this.mapToolToSpec(tool));
      if (safeTools.length === 0) return this.fail("tools/list failed: no callable safe tool");
      this.toolsCache = safeTools;
      this.connected = true;
      return { ok: true };
    } catch (err) {
      return this.fail(`connect exception: ${(err as Error).message}`);
    }
  }

  listTools(): ToolSpec[] {
    const base = this.connected ? this.toolsCache : this.defaultToolsHint();
    return withAliases(base);
  }

  /** Hint conservateur avant connect (gateway peut consulter listTools côté safety). */
  private defaultToolsHint(): ToolSpec[] {
    return [
      { name: "gmail.GMAIL_FETCH_EMAILS", description: "List recent emails (filterable by label/query)", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_FETCH_MESSAGE_BY_ID", description: "Get full content of an email by message ID", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_LIST_THREADS", description: "List email threads", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_GET_THREAD", description: "Get all messages in a thread", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_SEARCH_EMAILS", description: "Search emails by query (e.g. is:unread from:x)", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_GET_PROFILE", description: "Get authenticated user's Gmail profile", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_LIST_LABELS", description: "List labels in the user's mailbox", requiredScopes: ["gmail:read"] },
      { name: "gmail.GMAIL_SEND_EMAIL", description: "Send a new email", requiredScopes: ["gmail:read", "gmail:write"] },
      { name: "gmail.GMAIL_CREATE_EMAIL_DRAFT", description: "Create an email draft", requiredScopes: ["gmail:read", "gmail:write"] },
      { name: "gmail.GMAIL_REPLY_TO_THREAD", description: "Reply to an existing thread", requiredScopes: ["gmail:read", "gmail:write"] },
      { name: "gmail.GMAIL_MODIFY_THREAD_LABELS", description: "Add/remove labels on a thread", requiredScopes: ["gmail:read", "gmail:write"] },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.connected) return { ok: false, error: "gmail adapter not connected" };
    const rawName = tool.startsWith("gmail.") ? tool.slice("gmail.".length) : tool;
    const rawUpper = rawName.toUpperCase();
    if (isAdminTool(rawUpper)) {
      return {
        ok: false,
        error: `tool ${rawName} is in ADMIN_DENIED_TOOLS — requires explicit per-call confirmation (TBD)`,
      };
    }
    // Traduction alias (ex: GMAIL_SEARCH_EMAILS → GMAIL_FETCH_EMAILS) + remap args.
    const remoteName = resolveAlias(rawName);
    const callArgs = normalizeAliasArgs(rawUpper, args ?? {});
    try {
      const resp = await this.post("tools/call", { name: remoteName, arguments: callArgs });
      if (resp.error) {
        return { ok: false, error: `mcp error: ${resp.error.message}` };
      }
      const result = resp.result as ToolsCallResult;
      if (result.isError) {
        const txt = result.content?.map((c) => c.text).filter(Boolean).join("\n") ?? "(no detail)";
        return { ok: false, error: `mcp tool returned isError: ${txt.slice(0, 300)}` };
      }
      return { ok: true, data: result };
    } catch (err) {
      return this.fail(`tools/call failed: ${(err as Error).message}`);
    }
  }

  async dispose(): Promise<void> {
    this.connected = false;
    this.url = null;
    this.apiKey = null;
    this.toolsCache = [];
  }
}
