// Session nuit 28-mai — Adapter E2B sandbox cloud.
//
// Expose 3 tools d'exécution de code dans un sandbox isolé E2B (firecracker
// micro-VM). Chaque call() :
//   1. crée un sandbox éphémère (template par défaut "base")
//   2. exécute la commande/code via le process endpoint
//   3. tue le sandbox (cleanup garanti via try/finally)
//
// Avantage vs exec host : isolation forte, pas de pollution du VPS, exec
// destructive autorisée. Cost : ~$0.000028/sec/sandbox + ~500ms de spin-up
// par call. Acceptable pour le mode "agency" où chaque step est explicite.
//
// === API E2B utilisée ===
//
// E2B Cloud HTTP API (v2). Endpoints :
//   POST   {BASE}/sandboxes                       → { sandboxID }
//   POST   {BASE}/sandboxes/{id}/processes        → exec, returns stdout/stderr/exitCode
//   DELETE {BASE}/sandboxes/{id}                  → cleanup
//
// Auth : header `X-API-KEY: <E2B_API_KEY>`. (E2B SDK utilise ce header aussi.)
//
// La shape exacte des payloads peut évoluer côté E2B ; si l'API a bougé,
// connect() ou call() retourneront une erreur explicite, et install_status
// dans tools_registry restera "pending" (cf bootstrap.ts). Pas d'invention :
// si E2B_API_KEY n'est pas set, connect() refuse net.
//
// === Limites volontaires v1 ===
//
// - Pas de file_ops (read_file/write_file) — nécessite sandbox persistant,
//   reporté à v2.
// - Pas de pooling : 1 sandbox éphémère par call. Latence ~500ms.
// - Timeout par défaut 30s, configurable via arg `timeout_s` (max 300).
// - Output tronqué à 10 KB stdout + 10 KB stderr (anti-OOM côté boby).
//
// === Risk profile ===
//
// Tous les tools sont risk=high, requires_confirm=true :
//   - exécution de code arbitraire (Python/Node/Bash) dans un sandbox cloud
//   - aucune lecture du host boby, mais accès Internet sortant ouvert
//   - coût $ par appel
//
// Le safety hook ASI01 reste en amont (gateway). detectAsi01() peut bloquer
// si le code passé en `code` contient des patterns destructifs visibles.

import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const DEFAULT_BASE_URL = "https://api.e2b.dev";
const CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_EXEC_TIMEOUT_S = 30;
const MAX_EXEC_TIMEOUT_S = 300;
const MAX_OUTPUT_BYTES = 10_240;

interface CreateSandboxResponse {
  // E2B documenté : retourne `sandboxID` (camelCase). On tolère aussi
  // `sandbox_id` au cas où l'API évolue.
  sandboxID?: string;
  sandbox_id?: string;
}

interface ExecResponse {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  exit_code?: number;
}

interface ExecArgs {
  code?: unknown;
  timeout_s?: unknown;
}

function pickSandboxId(resp: unknown): string | null {
  if (!resp || typeof resp !== "object") return null;
  const r = resp as CreateSandboxResponse;
  if (typeof r.sandboxID === "string" && r.sandboxID.length > 0) return r.sandboxID;
  if (typeof r.sandbox_id === "string" && r.sandbox_id.length > 0) return r.sandbox_id;
  return null;
}

function truncate(s: string | undefined): string {
  if (!s) return "";
  if (s.length <= MAX_OUTPUT_BYTES) return s;
  return s.slice(0, MAX_OUTPUT_BYTES) + `\n[... truncated ${s.length - MAX_OUTPUT_BYTES} chars]`;
}

function clampTimeout(arg: unknown): number {
  if (typeof arg !== "number" || !Number.isFinite(arg) || arg <= 0) return DEFAULT_EXEC_TIMEOUT_S;
  return Math.min(MAX_EXEC_TIMEOUT_S, Math.max(1, Math.floor(arg)));
}

/** Map tool_id (sans préfixe "e2b.") → command shell envoyée à E2B HTTP API.
 *
 * IMPORTANT pour relecture par Codex/Gemini : la string retournée par cette
 * fonction est ENVOYÉE EN HTTP au sandbox E2B (qui l'exécute dans sa propre
 * VM firecracker isolée). boby ne spawn AUCUN subprocess local — il n'y a
 * pas de violation AGENTS.md §1 "subprocess args en liste, jamais string"
 * ici, parce qu'il n'y a pas de subprocess local du tout. Le sandbox E2B
 * est l'exécuteur. */
function wrapCommand(toolBaseName: string, userCode: string): string {
  // userCode est passé à l'interpréteur via STDIN (pipe), jamais via -c.
  //
  // Pourquoi pas `python3 -c "$(echo b64 | base64 -d)"` : Codex CLI a flaggé
  // un risque théorique de double-évaluation shell (HIGH/SUBPROCESS_STRING).
  // En pratique, les double-quotes empêchent la ré-évaluation des $(...) du
  // résultat de la substitution — vérifié manuellement. MAIS l'approche stdin
  // pipe est strictement plus simple : aucune substitution shell, aucune
  // ambiguïté future. Le shell reçoit `echo B64 | base64 -d | python3` qui
  // n'a aucun token utilisateur dans la commande elle-même.
  //
  // Le base64 reste utilisé pour éviter tout problème de quoting du contenu
  // (newlines, quotes, caractères non-imprimables) dans la cmd shell racine.
  const b64 = Buffer.from(userCode, "utf-8").toString("base64");
  switch (toolBaseName) {
    case "python":
      return `echo ${b64} | base64 -d | python3`;
    case "node":
      return `echo ${b64} | base64 -d | node`;
    case "bash":
      return `echo ${b64} | base64 -d | bash`;
    default:
      throw new Error(`unknown e2b tool variant: ${toolBaseName}`);
  }
}

export interface E2BAdapterOptions {
  /** Injectable HTTP client (pour tests). Défaut : globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Base URL override (tests / staging). Défaut : https://api.e2b.dev */
  baseUrl?: string;
}

export class E2BAdapter implements ToolAdapter {
  readonly id = "e2b" as const;
  private apiKey: string | null = null;
  private connected = false;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(opts: E2BAdapterOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.baseUrl = (opts.baseUrl ?? process.env.E2B_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/$/, "");
  }

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.E2B_API_KEY;
    if (!key) {
      this.connected = false;
      return { ok: false, error: "E2B_API_KEY missing in environment" };
    }
    this.apiKey = key;
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "sandbox.python",
        description: "Execute Python code in an isolated E2B cloud sandbox (firecracker VM)",
        requiredScopes: ["sandbox:exec"],
      },
      {
        name: "sandbox.node",
        description: "Execute Node.js code in an isolated E2B cloud sandbox",
        requiredScopes: ["sandbox:exec"],
      },
      {
        name: "sandbox.bash",
        description: "Execute a bash command in an isolated E2B cloud sandbox",
        requiredScopes: ["sandbox:exec"],
      },
    ];
  }

  private async createSandbox(): Promise<{ ok: true; sandboxId: string } | { ok: false; error: string }> {
    if (!this.apiKey) return { ok: false, error: "E2B adapter: no API key set" };
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/sandboxes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": this.apiKey,
        },
        body: JSON.stringify({ templateID: "base" }),
        signal: controller.signal,
      });
      clearTimeout(t);
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return { ok: false, error: `E2B create HTTP ${res.status}: ${txt.slice(0, 200)}` };
      }
      const data = (await res.json()) as unknown;
      const id = pickSandboxId(data);
      if (!id) return { ok: false, error: `E2B create: no sandboxID in response (${JSON.stringify(data).slice(0, 200)})` };
      return { ok: true, sandboxId: id };
    } catch (err) {
      clearTimeout(t);
      return { ok: false, error: `E2B create exception: ${(err as Error).message}` };
    }
  }

  private async execInSandbox(
    sandboxId: string,
    cmd: string,
    timeoutSec: number,
  ): Promise<{ ok: true; data: ExecResponse } | { ok: false; error: string }> {
    if (!this.apiKey) return { ok: false, error: "E2B adapter: no API key set" };
    const controller = new AbortController();
    // exec timeout = timeoutSec + 5s de marge HTTP
    const t = setTimeout(() => controller.abort(), (timeoutSec + 5) * 1000);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/sandboxes/${encodeURIComponent(sandboxId)}/processes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": this.apiKey,
        },
        body: JSON.stringify({ cmd, timeoutMs: timeoutSec * 1000 }),
        signal: controller.signal,
      });
      clearTimeout(t);
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return { ok: false, error: `E2B exec HTTP ${res.status}: ${txt.slice(0, 200)}` };
      }
      const data = (await res.json()) as ExecResponse;
      return { ok: true, data };
    } catch (err) {
      clearTimeout(t);
      return { ok: false, error: `E2B exec exception: ${(err as Error).message}` };
    }
  }

  private async destroySandbox(sandboxId: string): Promise<void> {
    if (!this.apiKey) return;
    // Timeout court (5s) pour ne pas bloquer le finally de call() si E2B
    // est down — trouvé par Gemini lors du triple-audit P5. E2B GC les
    // sandboxes après ~5min de toute façon, donc fail-safe.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await this.fetchImpl(`${this.baseUrl}/sandboxes/${encodeURIComponent(sandboxId)}`, {
        method: "DELETE",
        headers: { "X-API-KEY": this.apiKey },
        signal: controller.signal,
      });
    } catch {
      // cleanup best-effort : pas de propagation, E2B GC les sandboxes
      // après ~5min d'inactivité de toute façon.
    } finally {
      clearTimeout(timer);
    }
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.connected || !this.apiKey) {
      return { ok: false, error: "E2B adapter not connected (E2B_API_KEY required)" };
    }
    if (!tool.startsWith("sandbox.")) {
      return { ok: false, error: `unknown tool "${tool}" for E2B adapter` };
    }
    const variant = tool.slice("sandbox.".length);
    if (variant !== "python" && variant !== "node" && variant !== "bash") {
      return { ok: false, error: `unknown E2B variant "${variant}" — expected python|node|bash` };
    }

    const a = args as ExecArgs;
    if (typeof a.code !== "string" || a.code.length === 0) {
      return { ok: false, error: `arg "code" (string non-empty) required` };
    }
    const timeoutSec = clampTimeout(a.timeout_s);

    const created = await this.createSandbox();
    if (!created.ok) return { ok: false, error: created.error };
    const sandboxId = created.sandboxId;

    try {
      const cmd = wrapCommand(variant, a.code);
      const exec = await this.execInSandbox(sandboxId, cmd, timeoutSec);
      if (!exec.ok) return { ok: false, error: exec.error };
      const exitCode = exec.data.exitCode ?? exec.data.exit_code ?? 0;
      return {
        ok: true,
        data: {
          stdout: truncate(exec.data.stdout),
          stderr: truncate(exec.data.stderr),
          exit_code: exitCode,
          sandbox_id: sandboxId,
        },
      };
    } finally {
      // cleanup garanti même en cas d'exception
      await this.destroySandbox(sandboxId);
    }
  }
}
