// PR75 — Filesystem MCP adapter (premier vrai protocole JSON-RPC over stdio).
//
// Spawne le serveur officiel Anthropic `@modelcontextprotocol/server-filesystem`,
// dépendance VENDORÉE verrouillée, via `node <bin>` (plus de `npx -y` runtime —
// CRIT-01 maillon A). Communication : JSON-RPC 2.0 sur stdin/stdout du
// subprocess, messages newline-delimited.
//
// Lifecycle :
//   - lazy spawn au premier connect()
//   - kill explicite au shutdown via dispose()
//   - timeout 5s par requête, sinon error + le subprocess survit pour les
//     requêtes suivantes (pas de respawn auto).
//
// Scope mapping :
//   - tools readOnlyHint=true   → scope `fs:read`
//   - tools readOnlyHint=false  → scope `fs:write`
//
// IMPORTANT : la safety layer (gateway.ts) appelle safetyVerdict() AVANT
// chaque tools/call. Ce module ne réplique pas les checks de safety ; il
// trust que le gateway les a déjà passés.

import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";
import { safeEnv } from "../../../connectors/process.ts";

const SPAWN_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 5_000;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface ToolListItem {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

interface ToolsListResult { tools: ToolListItem[] }

interface ToolsCallResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  _meta?: unknown;
  /** Le serveur peut aussi renvoyer ses champs structurés. */
  [k: string]: unknown;
}

interface Pending {
  resolve: (value: JsonRpcResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface FilesystemAdapterOptions {
  /** Identifiant de conv (PR-ISO). "global" = comportement v0.75.0 (singleton partagé). */
  convId?: string;
  /** Roots autorisés. Si absent, dérivé de convId : data/workspaces/<convId>/ */
  allowedRoots?: string[];
}

import { createRequire } from "node:module";
import { mkdirSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath, dirname, sep } from "node:path";

// Racine commune des workspaces per-conv (PR-ISO). Override via BOBY_WORKSPACES_ROOT.
// Défaut sous data/ (et non ./workspaces) : en prod le service tourne avec
// ProtectHome=read-only et seul data/ est dans ReadWritePaths → `./workspaces`
// n'était PAS inscriptible (mkdir workspaces/<conv> → ENOENT), donc le filesystem
// MCP per-conversation était cassé (seul le root global /tmp marchait). data/ est
// inscriptible sous le sandbox → les workspaces per-conv fonctionnent.
const WORKSPACES_ROOT = resolvePath(process.env.BOBY_WORKSPACES_ROOT ?? "./data/workspaces");

const requireFromHere = createRequire(import.meta.url);

/**
 * Chemin du binaire filesystem MCP VENDORÉ. CRIT-01 (audit 10-juil, maillon A) :
 * on n'exécute plus `npx -y` (qui téléchargeait la DERNIÈRE version du paquet au
 * runtime = supply-chain RCE sous l'UID backend). Le serveur est désormais une
 * dépendance EXACTE verrouillée (package-lock + intégrité SHA) ; on résout son
 * binaire via son package.json (aucun champ `exports` restrictif) → robuste au
 * cwd, sans fetch réseau. L'entrypoint est lu depuis le champ `bin` du paquet
 * (robuste à un déplacement de dist/ lors d'un upgrade). Throw si la dépendance
 * ou le binaire est absent (fail-closed).
 */
function resolveFsMcpBin(): string {
  const pkgJsonPath = requireFromHere.resolve("@modelcontextprotocol/server-filesystem/package.json");
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { bin?: string | Record<string, string> };
  const binRel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.["mcp-server-filesystem"];
  if (!binRel) throw new Error("champ bin 'mcp-server-filesystem' absent du package.json vendoré");
  const binPath = resolvePath(dirname(pkgJsonPath), binRel);
  if (!existsSync(binPath)) throw new Error(`binaire filesystem MCP vendoré introuvable: ${binPath}`);
  return binPath;
}

/** Sanitize convId pour usage dans un path. Conservateur : a-z0-9_- uniquement. */
function sanitizeConvId(convId: string): string {
  const cleaned = convId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  // Le point fait partie du jeu autorisé, donc "." et ".." traversaient le
  // filtre intacts et resolve() les interprétait comme des sauts de répertoire :
  // convId=".." enracinait le serveur filesystem MCP sur data/ — soit
  // council.sqlite, audit.jsonl et les dumps, en lecture ET en écriture.
  if (/^\.+$/.test(cleaned)) return "default";
  return cleaned.length > 0 ? cleaned : "default";
}

/** Exposé pour les tests : le confinement doit être assertable sans spawn. */
export function _workspaceForConvId(convId: string): string {
  return workspaceFor(convId);
}

/** Exposé pour les tests : racine commune effective. */
export function _workspacesRoot(): string {
  return WORKSPACES_ROOT;
}

function workspaceFor(convId: string): string {
  const dir = resolvePath(WORKSPACES_ROOT, sanitizeConvId(convId));
  // Ceinture : quoi qu'il arrive au filtre ci-dessus, un workspace hors de la
  // racine commune est une erreur, pas un chemin à servir.
  if (dir !== WORKSPACES_ROOT && !dir.startsWith(WORKSPACES_ROOT + sep)) {
    throw new Error(`workspace hors de la racine des conversations: ${dir}`);
  }
  return dir;
}

/** Crée workspaces/<convId>/ avec permissions 0700 (sanctuaire conv). */
function ensureWorkspace(convId: string): string {
  const dir = workspaceFor(convId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Re-chmod au cas où le dossier existait déjà avec mauvaises permissions.
  try { chmodSync(dir, 0o700); } catch { /* best-effort */ }
  return dir;
}

export class FilesystemAdapter implements ToolAdapter {
  readonly id = "filesystem" as const;
  /** PR-ISO : convId associé à cette instance. "global" pour back-compat v0.75.0. */
  readonly convId: string;
  private child: ChildProcess | null = null;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private toolsCache: ToolSpec[] = [];
  private connected = false;
  private connecting = false;
  private allowedRoots: string[] = [];
  /** Override explicite des roots si fourni à la construction. */
  private explicitRoots: string[] | null = null;
  /** Timestamp dernier accès, utilisé par le pool LRU dans state.ts. */
  lastAccessTs = Date.now();

  constructor(opts: FilesystemAdapterOptions = {}) {
    this.convId = opts.convId ?? "global";
    this.explicitRoots = Array.isArray(opts.allowedRoots) && opts.allowedRoots.length > 0
      ? opts.allowedRoots
      : null;
  }

  /**
   * Prouve que l'instance a été créée avec exactement ces racines explicites.
   * Une conversation moteur ne doit jamais réutiliser un adapter construit
   * auparavant avec la racine implicite `data/workspaces/<convId>`.
   */
  hasExactExplicitRoots(roots: readonly string[]): boolean {
    if (!this.explicitRoots || this.explicitRoots.length !== roots.length) return false;
    return this.explicitRoots.every((root, index) =>
      resolvePath(root) === resolvePath(roots[index]!),
    );
  }

  private resolveAllowedRoots(): string[] {
    if (this.explicitRoots) return this.explicitRoots;
    // Backward-compat : pour "global" + env var legacy → on garde l'ancien chemin.
    if (this.convId === "global") {
      const raw = process.env.BOBY_FS_MCP_ROOTS;
      if (raw && raw.trim().length > 0) {
        return raw.split(":").map((p) => p.trim()).filter(Boolean);
      }
      return ["/tmp/boby-fs-eval"];
    }
    // PR-ISO : per-conv → workspaces/<convId>/ scopé, jamais accès à /tmp ni $HOME.
    return [ensureWorkspace(this.convId)];
  }

  private mapToolToSpec(t: ToolListItem): ToolSpec {
    const readOnly = t.annotations?.readOnlyHint === true;
    return {
      name: `filesystem.${t.name}`,
      description: (t.description ?? "").slice(0, 240),
      requiredScopes: readOnly ? ["fs:read"] : ["fs:read", "fs:write"],
    };
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let msg: JsonRpcResponse;
    try { msg = JSON.parse(line) as JsonRpcResponse; }
    catch { return; }
    if (typeof msg.id !== "number") return; // notifs ignorées pour PR75
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    p.resolve(msg);
  }

  private writeRequest(method: string, params?: unknown): Promise<JsonRpcResponse> {
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      if (!this.child || !this.child.stdin) {
        reject(new Error("subprocess not running"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`request timeout (${method}, id=${id})`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      const req: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
      try {
        this.child.stdin.write(JSON.stringify(req) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    if (this.connected) return { ok: true };
    if (this.connecting) {
      // Attente collaborative basique
      for (let i = 0; i < 50; i++) {
        await delay(50);
        if (this.connected) return { ok: true };
      }
      return { ok: false, error: "concurrent connect timeout" };
    }
    this.connecting = true;
    try {
      this.allowedRoots = this.resolveAllowedRoots();
      // Assurer qu'au moins le premier root existe (création best-effort).
      try {
        for (const r of this.allowedRoots) mkdirSync(r, { recursive: true });
      } catch { /* tolérant */ }

      // Binaire vendoré (dépendance verrouillée) — plus aucun `npx -y` runtime.
      let fsMcpBin: string;
      try {
        fsMcpBin = resolveFsMcpBin();
      } catch (err) {
        return {
          ok: false,
          error: `filesystem MCP indisponible (dépendance manquante): ${(err as Error).message}`,
        };
      }

      // PR-ISO : `detached: true` met le serveur filesystem dans un nouveau
      // process group (pgid = pid du child). Cleanup via `process.kill(-pgid)`
      // propage le signal à TOUT le groupe, évitant les orphelins.
      // CRIT-01 (maillon A) : on lance le binaire vendoré via `node` (plus de
      // fetch npx ni cache à écrire → compatible ProtectHome=read-only).
      // F10 : env ALLOWLISTÉ (safeEnv = PATH/HOME/locale) — un serveur filesystem
      // tiers ne doit jamais voir BOBY_GATEWAY_KEY / clés OAuth ; aucune cred requise.
      this.child = spawn(
        process.execPath,
        [fsMcpBin, ...this.allowedRoots],
        {
          stdio: ["pipe", "pipe", "pipe"],
          detached: true,
          env: safeEnv(),
        },
      );

      this.child.stdin!.on("error", () => {}); // EPIPE : l'événement exit rejette les requêtes en attente
      // Réception ligne par ligne sur stdout.
      this.child.stdout!.setEncoding("utf8");
      this.child.stdout!.on("data", (chunk: string) => {
        this.buffer += chunk;
        let idx: number;
        while ((idx = this.buffer.indexOf("\n")) !== -1) {
          const line = this.buffer.slice(0, idx);
          this.buffer = this.buffer.slice(idx + 1);
          this.handleLine(line);
        }
      });

      this.child.on("exit", (code) => {
        // Reject tous les pending.
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`subprocess exited code=${code}`));
        }
        this.pending.clear();
        this.connected = false;
        this.child = null;
      });

      // Initialize handshake.
      const initResp = await Promise.race([
        this.writeRequest("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "boby-mcp-gateway", version: "0.75.0" },
        }),
        new Promise<JsonRpcResponse>((_, rej) =>
          setTimeout(() => rej(new Error("initialize timeout")), SPAWN_TIMEOUT_MS)),
      ]);
      if (initResp.error) {
        return { ok: false, error: `initialize failed: ${initResp.error.message}` };
      }

      // Notification "initialized" (no id, no response).
      try {
        this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      } catch { /* tolérant */ }

      // Récupérer la liste des tools pour le cache.
      const listResp = await this.writeRequest("tools/list");
      if (listResp.error) {
        return { ok: false, error: `tools/list failed: ${listResp.error.message}` };
      }
      const result = listResp.result as ToolsListResult;
      this.toolsCache = (result.tools ?? []).map((t) => this.mapToolToSpec(t));

      this.connected = true;
      return { ok: true };
    } catch (err) {
      this.connected = false;
      if (this.child) {
        const pid = this.child.pid;
        try { if (pid !== undefined) process.kill(-pid, "SIGKILL"); } catch {}
        try { this.child.kill("SIGKILL"); } catch {}
        this.child = null;
      }
      return { ok: false, error: `connect exception: ${(err as Error).message}` };
    } finally {
      this.connecting = false;
    }
  }

  isConnected(): boolean { return this.connected && this.child !== null; }

  listTools(): ToolSpec[] {
    return this.toolsCache.length > 0 ? this.toolsCache : this.defaultToolsHint();
  }

  /** Stub conservateur si on n'a pas encore initialize (gateway peut consulter
   *  listTools() côté safety avant connect). Reflète la taxonomie observée. */
  private defaultToolsHint(): ToolSpec[] {
    return [
      { name: "filesystem.read_text_file", description: "Read a file", requiredScopes: ["fs:read"] },
      { name: "filesystem.list_directory", description: "List a directory", requiredScopes: ["fs:read"] },
      { name: "filesystem.search_files", description: "Glob search", requiredScopes: ["fs:read"] },
      { name: "filesystem.write_file", description: "Overwrite a file", requiredScopes: ["fs:read", "fs:write"] },
      { name: "filesystem.create_directory", description: "Create a dir", requiredScopes: ["fs:read", "fs:write"] },
      { name: "filesystem.edit_file", description: "Edit a file", requiredScopes: ["fs:read", "fs:write"] },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.isConnected()) return { ok: false, error: "filesystem adapter not connected" };
    const remoteName = tool.startsWith("filesystem.") ? tool.slice("filesystem.".length) : tool;
    let resp: JsonRpcResponse;
    try {
      resp = await this.writeRequest("tools/call", { name: remoteName, arguments: args });
    } catch (err) {
      return { ok: false, error: `tools/call failed: ${(err as Error).message}` };
    }
    if (resp.error) {
      return { ok: false, error: `mcp error: ${resp.error.message}` };
    }
    const result = resp.result as ToolsCallResult;
    if (result.isError) {
      const txt = result.content?.map((c) => c.text).filter(Boolean).join("\n") ?? "(no detail)";
      return { ok: false, error: `mcp tool returned isError: ${txt.slice(0, 300)}` };
    }
    return { ok: true, data: result };
  }

  /** Termine le subprocess. Idempotent.
   *
   *  PR-ISO : kill le process GROUP (pgid = child.pid grâce à detached:true)
   *  pour récupérer d'éventuels enfants du serveur filesystem. Sans ça, un
   *  enfant survivant deviendrait orphelin (reparenté à init).
   */
  async dispose(): Promise<void> {
    if (!this.child) return;
    const pid = this.child.pid;
    const killGroup = (sig: NodeJS.Signals): void => {
      if (pid === undefined) return;
      try { process.kill(-pid, sig); } catch { /* group may be gone */ }
      // Fallback : kill direct au cas où detached aurait échoué.
      try { this.child?.kill(sig); } catch { /* ignore */ }
    };
    killGroup("SIGTERM");
    // Laisse 800ms puis SIGKILL si encore vivant (sous le seuil 1s du test).
    await delay(800);
    killGroup("SIGKILL");
    this.child = null;
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("adapter disposed"));
    }
    this.pending.clear();
  }
}
