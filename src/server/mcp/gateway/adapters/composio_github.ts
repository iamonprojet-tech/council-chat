// PR76 — GitHub MCP adapter via Composio.
//
// Composio héberge un serveur MCP qui expose les tools GitHub (issues, PRs,
// branches…) avec OAuth déjà géré côté Composio. boby parle JSON-RPC HTTP
// (POST) à l'URL fournie par l'utilisateur (`COMPOSIO_GITHUB_MCP_URL`).
//
// Différences vs FilesystemAdapter :
//   - HTTP fetch, pas subprocess stdio
//   - Pas de cleanup lourd (juste fermer les requêtes en cours)
//   - Auth via header `x-api-key` ou similar selon Composio
//
// Scope mapping (3 niveaux pour GitHub) :
//   - gh:read   : list_issues, get_pr, list_prs, get_repo_details
//   - gh:write  : create_issue_comment, create_pr_comment, create_branch, create_pr
//   - gh:admin  : delete_*, force_push, merge_pr — DEFAULT DENY même avec scope,
//                 nécessite confirmation explicite per call (à designer PR77+)
//
// IMPORTANT : safety hook obligatoire reste en amont via gateway. Cet adapter
// ne réplique pas les checks de safety, sauf le bloc admin-deny qui est un
// hard-coded refusal interne (ceinture+bretelles).

import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";
import { validateComposioMcpUrl } from "./composio_security.ts";

const DEFAULT_TIMEOUT_MS = 15_000;
// Tools considered "admin" — hard-refused au niveau adapter même si scope gh:admin.
// Le user devra acquitter un challenge externe pour les autoriser (PR77+).
const ADMIN_DENIED_TOOLS = new Set([
  "GITHUB_DELETE_REPO",
  "GITHUB_DELETE_BRANCH",
  "GITHUB_FORCE_PUSH",
  "GITHUB_MERGE_PR",
  "GITHUB_DELETE_ISSUE_COMMENT",
  "GITHUB_DELETE_PR_COMMENT",
]);

const READ_TOOLS = new Set([
  "GITHUB_LIST_ISSUES",
  "GITHUB_GET_ISSUE",
  "GITHUB_GET_PR",
  "GITHUB_LIST_PRS",
  "GITHUB_GET_REPO_DETAILS",
  "GITHUB_GET_REPO",
  "GITHUB_LIST_REPOS",
  "GITHUB_LIST_COMMITS",
  "GITHUB_GET_COMMIT",
  "GITHUB_LIST_BRANCHES",
  "GITHUB_GET_USER",
  "GITHUB_LIST_FILES",
  "GITHUB_GET_FILE_CONTENTS",
]);

const WRITE_TOOLS = new Set([
  "GITHUB_CREATE_ISSUE",
  "GITHUB_CREATE_ISSUE_COMMENT",
  "GITHUB_CREATE_PR_COMMENT",
  "GITHUB_CREATE_BRANCH",
  "GITHUB_CREATE_PR",
  "GITHUB_UPDATE_ISSUE",
  "GITHUB_UPDATE_PR",
  "GITHUB_CREATE_OR_UPDATE_FILE",
]);

function isAdminTool(remoteName: string): boolean {
  const upper = remoteName.toUpperCase();
  if (ADMIN_DENIED_TOOLS.has(upper)) return true;
  return upper.split("_").some((token) => ["DELETE", "FORCE", "HARD", "MERGE"].includes(token));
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

function scopesForTool(remoteName: string): string[] {
  const upper = remoteName.toUpperCase();
  if (isAdminTool(upper)) return ["gh:admin"]; // sera deny par l'adapter de toute façon
  if (READ_TOOLS.has(upper)) return ["gh:read"];
  if (WRITE_TOOLS.has(upper)) return ["gh:read", "gh:write"];
  // Composio nomme parfois CREATE_AN_X / GET_AN_X (vs exact match WRITE_TOOLS set).
  // On scanne le verbe partout dans le nom.
  // Verbs destructifs hard-deny si scope manquant. Tokens séparés par underscore
  // (Composio : GITHUB_DELETE_AN_ISSUE, GITHUB_CREATE_AN_ISSUE, etc.) — on split.
  const tokens = upper.split("_");
  if (tokens.some((t) => ["CREATE", "UPDATE", "PATCH", "MERGE", "PUSH", "FORK", "TRANSFER", "MOVE"].includes(t))) {
    return ["gh:read", "gh:write"];
  }
  // Tout le reste = lecture (LIST, GET, SEARCH, etc.)
  return ["gh:read"];
}

export class ComposioGithubAdapter implements ToolAdapter {
  readonly id = "github" as const;
  private connected = false;
  private url: string | null = null;
  private apiKey: string | null = null;
  private nextId = 1;
  private toolsCache: ToolSpec[] = [];

  private resolveConfig(): { url: string | null; apiKey: string | null } {
    const rawUrl = process.env.COMPOSIO_GITHUB_MCP_URL ?? null;
    if (!rawUrl) return { url: null, apiKey: null };
    // Composio v3 exige user_id OU connected_account_id en query string.
    // Si l'URL n'en a pas, on en append depuis env (COMPOSIO_GITHUB_USER_ID
    // ou COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID). Pattern transposable pour
    // d'autres services Composio (Slack, etc.) via COMPOSIO_<SVC>_USER_ID.
    const u = new URL(validateComposioMcpUrl(rawUrl));
    const hasUser = u.searchParams.has("user_id") || u.searchParams.has("connected_account_id");
    if (!hasUser) {
      const userId = process.env.COMPOSIO_GITHUB_USER_ID;
      const accId = process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID;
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
    if (!this.url) throw new Error("composio url not set");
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
      // Composio peut retourner SSE ou JSON. On gère les deux.
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/event-stream")) {
        const text = await res.text();
        // Parse le premier event "data:" qui contient du JSON-RPC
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
      name: `github.${t.name}`,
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
      return this.fail(`invalid COMPOSIO_GITHUB_MCP_URL: ${(err as Error).message}`);
    }
    if (!cfg.url) {
      return this.fail("COMPOSIO_GITHUB_MCP_URL missing in environment");
    }
    this.url = cfg.url;
    this.apiKey = cfg.apiKey;

    try {
      const init = await this.post("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "boby-mcp-gateway", version: "0.76.0" },
      });
      if (init.error) {
        return this.fail(`initialize failed: ${init.error.message}`);
      }
      // Notification "initialized" (best effort, ignore failure)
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
      } catch { /* tolérant */ }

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
    return this.connected ? this.toolsCache : this.defaultToolsHint();
  }

  /** Hint conservateur avant connect (gateway peut consulter listTools côté safety). */
  private defaultToolsHint(): ToolSpec[] {
    return [
      { name: "github.GITHUB_GET_A_REPOSITORY", description: "Get repository details", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_LIST_REPOSITORY_ISSUES", description: "List issues in a repo", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_GET_AN_ISSUE", description: "Get an issue", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_LIST_PULL_REQUESTS", description: "List pull requests", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_GET_A_PULL_REQUEST", description: "Get a pull request", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_LIST_COMMITS_ON_A_PULL_REQUEST", description: "List commits on a PR", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_GET_REPOSITORY_CONTENT", description: "Get repo file content", requiredScopes: ["gh:read"] },
      { name: "github.GITHUB_CREATE_AN_ISSUE", description: "Create an issue", requiredScopes: ["gh:read", "gh:write"] },
      { name: "github.GITHUB_CREATE_AN_ISSUE_COMMENT", description: "Comment on an issue", requiredScopes: ["gh:read", "gh:write"] },
      { name: "github.GITHUB_CREATE_A_PULL_REQUEST", description: "Open a PR", requiredScopes: ["gh:read", "gh:write"] },
      { name: "github.GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST", description: "Comment on PR review", requiredScopes: ["gh:read", "gh:write"] },
      { name: "github.GITHUB_CREATE_A_REFERENCE", description: "Create a Git ref (branch/tag)", requiredScopes: ["gh:read", "gh:write"] },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.connected) return { ok: false, error: "github adapter not connected" };
    const remoteName = tool.startsWith("github.") ? tool.slice("github.".length) : tool;
    // Hard-deny pour les tools admin, même si le scope gh:admin était passé en amont.
    // C'est une protection supplémentaire (ceinture+bretelles) contre la suractivation
    // d'un scope admin en UI ou par mauvais design futur.
    if (isAdminTool(remoteName)) {
      return {
        ok: false,
        error: `tool ${remoteName} is in ADMIN_DENIED_TOOLS — requires explicit per-call confirmation (TBD PR77+)`,
      };
    }
    try {
      const resp = await this.post("tools/call", { name: remoteName, arguments: args });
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
