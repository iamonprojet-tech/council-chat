import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { assertPublicHttpUrl } from "./ssrf_guard.ts";
import { scrubbedEnv } from "../../services/env_scrub.ts";

export type MCPExternalTransport = "http" | "stdio";
export type MCPExternalAuthScheme = "bearer" | "basic";

export interface MCPExternalClientOptions {
  transport: MCPExternalTransport;
  endpoint: string;
  authToken?: string | null;
  authScheme?: MCPExternalAuthScheme;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Tests d'intégration uniquement : autorise un endpoint loopback/privé. */
  allowInternalEndpoint?: boolean;
  /** Injection fetch pour tests (défaut : global fetch). */
  fetchImpl?: typeof fetch;
  /**
   * Tests uniquement : permet d'exercer le protocole stdio avec un faux
   * serveur local. Jamais activé par les routes ou services de production.
   */
  allowHostStdioForTest?: boolean;
}

const MAX_TOOL_PAGES = 20;
const MAX_TOOLS = 500;

export interface MCPToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: {
    destructiveHint?: boolean;
    readOnlyHint?: boolean;
    openWorldHint?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingRpc {
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;
// Garde anti-DoS sur une réponse JSON-RPC unique. 1 Mo : un catalogue tools/list
// réel peut être volumineux (ex. Higgsfield = 35 outils ≈ 274 Ko en SSE) tout en
// restant borné. Override possible par serveur via options.maxOutputBytes.
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
// Cap de redirections suivies manuellement (cf. requestHttp). Aligné sur
// media/storage.ts. Chaque hop est revalidé contre la garde SSRF.
const MAX_HTTP_REDIRECTS = 5;

// Handshake MCP (stdio) : un serveur conforme (FastMCP, etc.) refuse toute
// requête `tools/list`/`tools/call` AVANT la séquence d'initialisation
// `initialize` → `notifications/initialized` (réponse -32602 "Received request
// before initialization was complete"). On annonce la dernière version de
// protocole connue ; le serveur négocie et renvoie la sienne (on ne l'impose
// pas). Le transport HTTP/streamable reste sans handshake explicite (les
// serveurs SSE rencontrés sont stateless-tolérants) → on ne touche pas ce chemin.
const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_CLIENT_INFO = { name: "boby", version: "1.0.0" } as const;

export class MCPExternalClient {
  private readonly transport: MCPExternalTransport;
  private readonly endpoint: string;
  private readonly authToken: string | null;
  private readonly authScheme: MCPExternalAuthScheme;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private connected = false;
  /** stdio uniquement : handshake `initialize`/`initialized` effectué. */
  private initialized = false;
  private nextId = 1;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = "";
  private readonly pending = new Map<number, PendingRpc>();
  private lastStderr = "";
  private readonly allowInternalEndpoint: boolean;
  private readonly allowHostStdioForTest: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MCPExternalClientOptions) {
    this.transport = options.transport;
    this.endpoint = options.endpoint;
    this.authToken = options.authToken ?? null;
    this.authScheme = options.authScheme ?? "bearer";
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.allowInternalEndpoint = options.allowInternalEndpoint ?? false;
    this.allowHostStdioForTest = options.allowHostStdioForTest ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async connect(): Promise<{ ok: boolean; error?: string }> {
    if (this.connected) return { ok: true };
    if (this.transport === "http") {
      try {
        // Garde SSRF : refuse loopback/privé/link-local/IMDS/mesh. Re-résout le
        // DNS à chaque connect (autoritatif vs un endpoint stocké jadis public).
        await assertPublicHttpUrl(this.endpoint, { allowInternal: this.allowInternalEndpoint });
        this.connected = true;
        return { ok: true };
      } catch (err) {
        return { ok: false, error: `invalid HTTP MCP endpoint: ${(err as Error).message}` };
      }
    }

    // Fail-closed : un endpoint stdio est une commande locale. Le lancer depuis
    // le serveur Boby donnerait au package tiers le compte de service et son
    // filesystem. Le transport reste lisible en DB pour compatibilité, mais
    // doit être exécuté dans une sandbox dédiée avant toute réactivation.
    if (!this.allowHostStdioForTest) {
      return {
        ok: false,
        error: "stdio MCP désactivé : exécution de processus sur l'hôte interdite",
      };
    }

    let command: string[];
    try {
      command = parseCommandLine(this.endpoint);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    if (command.length === 0) return { ok: false, error: "stdio MCP command is empty" };

    const [file, ...args] = command;
    // Nouveau process = nouvelle session MCP : on re-handshake (évite qu'un
    // `initialized` périmé d'une session précédente fasse sauter l'initialize
    // sur le nouveau child).
    this.initialized = false;
    const child = spawn(file!, args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      // Audit sécu 2026-06-15 (F10) : un serveur MCP stdio externe ne doit pas
      // hériter des secrets applicatifs (BOBY_GATEWAY_KEY, clés API). On utilise
      // scrubbedEnv (denylist) plutôt qu'une allowlist stricte pour préserver
      // l'env bénin dont un serveur tiers peut dépendre (ex: deep-search lit ses
      // propres clés depuis son ~/.env, mais a besoin de PATH/HOME/NODE_*).
      env: scrubbedEnv(),
    });
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.lastStderr = (this.lastStderr + chunk.toString("utf8")).slice(-4096);
    });
    // Listener 'error' OBLIGATOIRE sur stdin : une écriture sur un pipe dont le
    // serveur a fermé l'extrémité de lecture (EPIPE — ex. process qui meurt
    // juste après sa réponse `initialize`) émet un 'error' sur le Writable ;
    // sans listener, Node le transforme en exception non gérée qui crashe tout
    // le process hôte (DoS). Couvre les deux sites d'écriture (handshake +
    // requestStdio). On déconnecte proprement et on rejette les requêtes en vol.
    child.stdin.on("error", (err: Error) => {
      this.connected = false;
      this.lastStderr = (this.lastStderr + `\n[stdin error] ${err.message}`).slice(-4096);
      this.rejectAll(err);
    });
    child.once("exit", (code, signal) => {
      this.connected = false;
      this.rejectAll(
        new Error(`stdio MCP process exited code=${code ?? "null"} signal=${signal ?? "null"}`),
      );
    });

    const spawned = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const settle = (result: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      child.once("error", (err) => {
        this.connected = false;
        settle({ ok: false, error: `spawn failed: ${err.message}` });
      });
      child.once("spawn", () => {
        this.connected = true;
        settle({ ok: true });
      });
      setTimeout(() => {
        if (!settled) {
          this.connected = true;
          settle({ ok: true });
        }
      }, 50).unref();
    });
    if (!spawned.ok) return spawned;

    // Handshake MCP obligatoire pour stdio (FastMCP refuse sinon tools/list).
    try {
      await this.handshakeStdio();
    } catch (err) {
      this.connected = false;
      return { ok: false, error: `MCP initialize failed: ${(err as Error).message}` };
    }
    return { ok: true };
  }

  /**
   * Séquence d'initialisation MCP sur le canal stdio :
   *   1. requête `initialize` (négociation de version + capabilities)
   *   2. notification `notifications/initialized` (sans id, sans réponse)
   * Idempotent : ne re-handshake pas si déjà initialisé.
   */
  private async handshakeStdio(): Promise<void> {
    if (this.initialized) return;
    await this.requestStdio({
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: MCP_CLIENT_INFO,
      },
    });
    this.notifyStdio({ jsonrpc: "2.0", method: "notifications/initialized" });
    this.initialized = true;
  }

  /** Écrit une notification JSON-RPC (sans id) sur stdin — aucune réponse attendue. */
  private notifyStdio(notification: { jsonrpc: "2.0"; method: string; params?: unknown }): void {
    if (!this.child) return;
    this.child.stdin.write(`${JSON.stringify(notification)}\n`, "utf8");
  }

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Liste complète : un serveur peut répondre par pages (`nextCursor`). Sans les suivre, un gros
   * serveur perdait une partie de ses outils tout en s'affichant « prêt ». Bornée en pages et en outils.
   */
  async list_tools(): Promise<MCPToolDefinition[]> {
    const all: MCPToolDefinition[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES && all.length < MAX_TOOLS; page++) {
      const result = await this.request("tools/list", cursor ? { cursor } : {}) as { tools?: unknown; nextCursor?: unknown };
      if (!Array.isArray(result?.tools)) throw new Error("MCP tools/list response missing tools[]");
      all.push(...result.tools.filter(isMcpToolDefinition));
      if (typeof result.nextCursor !== "string" || result.nextCursor === "" || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    return all.slice(0, MAX_TOOLS);
  }

  async call_tool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (typeof name !== "string" || name.length === 0) {
      throw new Error("MCP tools/call requires a non-empty tool name");
    }
    return await this.request("tools/call", {
      name,
      arguments: args,
    });
  }

  listTools(): Promise<MCPToolDefinition[]> {
    return this.list_tools();
  }

  callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.call_tool(name, args);
  }

  async close(): Promise<void> {
    if (!this.child) {
      this.connected = false;
      this.initialized = false;
      return;
    }
    const child = this.child;
    this.child = null;
    this.connected = false;
    this.initialized = false;
    this.rejectAll(new Error("MCP external client closed"));
    if (child.exitCode !== null || child.killed) return;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once("exit", done);
      child.kill("SIGTERM");
      setTimeout(() => {
        // `!child.killed` est faux dès l'envoi du SIGTERM ci-dessus : la conjonction
        // annulait ce SIGKILL de secours (mesuré). signalCode complète exitCode.
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        resolve();
      }, 500).unref();
    });
  }

  private async request(method: string, params?: unknown): Promise<unknown> {
    if (!this.connected) {
      const conn = await this.connect();
      if (!conn.ok) throw new Error(conn.error ?? "MCP external connect failed");
    }
    const req: JsonRpcRequest = {
      jsonrpc: "2.0",
      id: this.nextId++,
      method,
      params,
    };
    if (this.transport === "http") return await this.requestHttp(req);
    return await this.requestStdio(req);
  }

  private async requestHttp(req: JsonRpcRequest): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchWithSafeRedirects(JSON.stringify(req), controller.signal);
      const text = await readResponseTextCapped(res, this.maxOutputBytes);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
      }
      // Streamable-HTTP : la réponse peut être encadrée en SSE (text/event-stream)
      // au lieu d'un JSON brut. On parse alors les events "data: <json>".
      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/event-stream")) {
        return parseSseJsonRpcResult(text, req.id);
      }
      return parseJsonRpcResult(text, req.id);
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw new Error(`MCP HTTP request timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * POST vers l'endpoint en suivant les redirects MANUELLEMENT.
   *
   * `fetch` en `redirect:"follow"` (défaut) laisserait un serveur MCP public
   * rediriger boby vers une adresse interne (loopback, IMDS 169.254.169.254,
   * mesh Tailscale) via un simple 3xx : la garde SSRF ne valide que l'URL
   * initiale au connect (audit H1). On revalide donc CHAQUE hop avant de le
   * suivre. L'endpoint configuré peut être interne (opt-in test
   * allowInternalEndpoint) mais une cible de redirection est une donnée non
   * fiable → toujours strictement validée.
   *
   * Un redirect ne peut rester QUE sur l'origine configurée (scheme+host+port).
   * Une cible cross-origin est refusée : sinon le corps JSON-RPC (args d'outils,
   * prompts) ET le bearer partiraient vers un hôte tiers — c'est précisément le
   * vecteur redirect-SSRF/exfil (audit H1/H2). Un endpoint MCP est fixe ;
   * l'opérateur enregistre l'URL finale plutôt que de compter sur un redirect.
   */
  private async fetchWithSafeRedirects(body: string, signal: AbortSignal): Promise<Response> {
    const headers = this.httpHeaders();
    let current = this.endpoint;
    for (let hop = 0; hop <= MAX_HTTP_REDIRECTS; hop++) {
      // Tous les hops partagent l'origine de l'endpoint (une cible cross-origin
      // est refusée plus bas) → même politique allowInternal qu'au connect : un
      // redirect same-origin sur un serveur de test interne reste valide.
      await assertPublicHttpUrl(current, { allowInternal: this.allowInternalEndpoint });
      const res = await this.fetchImpl(current, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal,
      });
      if (res.status < 300 || res.status >= 400) return res;
      const location = res.headers.get("location");
      if (!location) throw new Error(`MCP HTTP redirect ${res.status} without Location`);
      const next = new URL(location, current).toString();
      if (!sameOrigin(next, this.endpoint)) {
        throw new Error(`MCP HTTP cross-origin redirect refused (${new URL(next).origin})`);
      }
      current = next;
    }
    throw new Error(`MCP HTTP redirect limit exceeded (${MAX_HTTP_REDIRECTS})`);
  }

  private requestStdio(req: JsonRpcRequest): Promise<unknown> {
    if (!this.child || !this.connected) {
      return Promise.reject(new Error("stdio MCP process is not connected"));
    }
    const payload = `${JSON.stringify(req)}\n`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(req.id);
        reject(new Error(`MCP stdio request timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      this.pending.set(req.id, { timer, resolve, reject });
      this.child!.stdin.write(payload, "utf8", (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(req.id);
        reject(new Error(`stdio write failed: ${err.message}`));
      });
    });
  }

  private onStdout(chunk: Buffer): void {
    this.stdoutBuffer += chunk.toString("utf8");
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > this.maxOutputBytes) {
      this.stdoutBuffer = "";
      this.rejectAll(new Error(`MCP stdio response exceeded ${this.maxOutputBytes} bytes`));
      return;
    }

    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.length === 0) continue;
      let parsed: JsonRpcResponse;
      try {
        parsed = JSON.parse(line) as JsonRpcResponse;
      } catch {
        continue;
      }
      const id = typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
      if (!Number.isFinite(id)) continue;
      const pending = this.pending.get(id);
      if (!pending) continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (parsed.error) {
        pending.reject(new Error(jsonRpcErrorMessage(parsed.error)));
      } else {
        pending.resolve(parsed.result);
      }
    }
  }

  private httpHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      // Streamable-HTTP MCP : certains serveurs (ex. Higgsfield) répondent en
      // text/event-stream et renvoient 406 si l'Accept ne le propose pas.
      accept: "application/json, text/event-stream",
    };
    if (!this.authToken) return headers;
    if (/^(?:Bearer|Basic)\s+/i.test(this.authToken)) {
      headers.authorization = this.authToken;
    } else if (this.authScheme === "basic") {
      headers.authorization = `Basic ${this.authToken}`;
    } else {
      headers.authorization = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  private rejectAll(err: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }

  getDebugState(): { lastStderr: string } {
    return { lastStderr: this.lastStderr };
  }
}

function parseJsonRpcResult(text: string, expectedId: number): unknown {
  let parsed: JsonRpcResponse;
  try {
    parsed = JSON.parse(text) as JsonRpcResponse;
  } catch (err) {
    throw new Error(`invalid JSON-RPC response: ${(err as Error).message}`);
  }
  const id = typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
  if (Number.isFinite(id) && id !== expectedId) {
    throw new Error(`JSON-RPC id mismatch: expected ${expectedId}, got ${parsed.id}`);
  }
  if (parsed.error) throw new Error(jsonRpcErrorMessage(parsed.error));
  return parsed.result;
}

/**
 * Parse une réponse JSON-RPC encadrée en SSE (transport Streamable-HTTP).
 *
 * Format : events séparés par une ligne vide ; au sein d'un event, les lignes
 * `data:` sont concaténées avec `\n` (spec SSE). On parse chaque event en
 * JSON-RPC et on retient la réponse dont l'`id` correspond à la requête ;
 * à défaut, la dernière réponse porteuse d'un `result`/`error`. Les lignes
 * `event:`/`id:`/`retry:`/commentaires `:` sont ignorées.
 */
function parseSseJsonRpcResult(text: string, expectedId: number): unknown {
  const events = text.split(/\r?\n\r?\n/);
  let fallback: JsonRpcResponse | null = null;
  let lastError: Error | null = null;
  let sawData = false;
  for (const ev of events) {
    const dataLines: string[] = [];
    for (const line of ev.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (dataLines.length === 0) continue;
    sawData = true;
    let parsed: JsonRpcResponse;
    try {
      parsed = JSON.parse(dataLines.join("\n")) as JsonRpcResponse;
    } catch (err) {
      lastError = new Error(`invalid JSON in SSE data: ${(err as Error).message}`);
      continue;
    }
    const id = typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
    if (Number.isFinite(id) && id === expectedId) {
      if (parsed.error) throw new Error(jsonRpcErrorMessage(parsed.error));
      return parsed.result;
    }
    if (parsed.result !== undefined || parsed.error) fallback = parsed;
  }
  if (fallback) {
    if (fallback.error) throw new Error(jsonRpcErrorMessage(fallback.error));
    return fallback.result;
  }
  if (!sawData) throw new Error("SSE MCP response contained no data: payload");
  throw lastError ?? new Error(`SSE MCP response missing JSON-RPC id ${expectedId}`);
}

function jsonRpcErrorMessage(error: { code?: number; message?: string; data?: unknown }): string {
  const code = typeof error.code === "number" ? `${error.code}: ` : "";
  const message = typeof error.message === "string" ? error.message : "JSON-RPC error";
  return `${code}${message}`;
}

export async function readResponseTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`MCP HTTP response exceeded ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`MCP HTTP response exceeded ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Même origine (protocole + hôte + port) ? URL invalide → false (défensif). */
function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Nom d'outil acceptable d'un serveur distant : lettres, chiffres, `_`, `-`, `.`, 128 au plus
 * (forme recommandée par MCP). Ce nom rejoint l'identifiant de l'outil, donc les consignes des
 * IA et l'écran : un nom contenant des espaces ou des sauts de ligne y injecterait du texte.
 */
export function isSafeMcpToolName(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(name);
}

function isMcpToolDefinition(value: unknown): value is MCPToolDefinition {
  // Un outil au nom non conforme est ignoré : il ne peut pas être appelé sous un autre nom.
  return typeof value === "object" && value !== null && isSafeMcpToolName((value as { name?: unknown }).name);
}

export function parseCommandLine(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let escaping = false;

  for (const ch of command) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        out.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (escaping) current += "\\";
  if (quote) throw new Error("unterminated quote in stdio MCP command");
  if (current.length > 0) out.push(current);
  return out;
}
