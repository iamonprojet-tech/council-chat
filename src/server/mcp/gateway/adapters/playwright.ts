// PR77 — Playwright MCP adapter (4e adaptateur, après tavily/filesystem/composio_github).
//
// Spawne le serveur MCP officiel Microsoft `@playwright/mcp` via `npx -y` et
// dialogue en JSON-RPC 2.0 newline-delimited sur stdin/stdout (même pattern
// que filesystem PR75).
//
// Lifecycle :
//   - lazy spawn au premier connect() ; Chromium headless démarre par
//     `@playwright/mcp` au 1er `tools/call`, pas au connect().
//   - kill explicite via dispose() (SIGTERM puis SIGKILL après 1s).
//   - request timeout 30s (browser actions sont lentes vs filesystem 5s).
//
// Surface tools (5 exposés) :
//   - playwright.navigate        URL allowlist + safety patterns avant call
//   - playwright.click           selector check
//   - playwright.type            selector check + arg patterns dans safety.ts
//   - playwright.screenshot      → /tmp/playwright_screenshots/<sha256>.png
//   - playwright.get_text        retourne le text content du DOM
//
// Scopes :
//   - navigate / get_text / screenshot → `web:read`
//   - click / type                     → `web:read`, `web:write`
//
// URL allowlist :
//   - défaut : *.github.com, *.wikipedia.org, *.stackoverflow.com
//   - override via env BOBY_PW_URL_ALLOWLIST (CSV de domaines, "*." accepté).
//   - hors allowlist → ToolCallResult.ok=false avec error "ASI03 URL hors allowlist"
//     (le safety layer central voit aussi javascript:, file://, data:base64, etc.).
//
// Headless TOUJOURS true, aucune option headed exposée.
//
// IMPORTANT : la safety layer (gateway.ts) appelle safetyVerdict() AVANT
// chaque tools/call. L'allowlist URL est une 2e ligne de défense locale au
// domaine browser, pas un remplacement du hook safety global.

import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const SPAWN_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;
const NAVIGATION_TIMEOUT_MS = 15_000;
const PAGE_TIMEOUT_MS = 30_000;
const SCREENSHOT_DIR = "/tmp/playwright_screenshots";
const SCREENSHOT_MAX_FILES = 50;
// Anti-abuse : limite le nombre de navigate sur une fenêtre glissante.
// Couvre ASI08 (excessive agency / runaway scraping) au niveau adapter,
// en plus du safety hook central.
const NAVIGATE_RATE_WINDOW_MS = 60_000;
const NAVIGATE_RATE_MAX = 30;

const DEFAULT_ALLOWLIST = [
  "*.github.com",
  "*.wikipedia.org",
  "*.stackoverflow.com",
];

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

interface ToolsCallResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  [k: string]: unknown;
}

interface Pending {
  resolve: (value: JsonRpcResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** Parse "*.github.com,*.wikipedia.org" → ["*.github.com","*.wikipedia.org"]. */
export function parseAllowlist(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) return DEFAULT_ALLOWLIST;
  return raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** Vrai si `url` matche au moins un pattern de la allowlist. */
export function isUrlAllowed(url: string, allowlist: string[]): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  for (const pattern of allowlist) {
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1); // ".github.com"
      if (host === suffix.slice(1) || host.endsWith(suffix)) return true;
    } else if (host === pattern.toLowerCase()) {
      return true;
    }
  }
  return false;
}

/** Garde max N fichiers dans SCREENSHOT_DIR (rotation FIFO par mtime). */
export function rotateScreenshots(dir: string = SCREENSHOT_DIR, max: number = SCREENSHOT_MAX_FILES): void {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".png"));
  } catch {
    return;
  }
  if (files.length <= max) return;
  const stamped = files
    .map((f) => {
      const full = join(dir, f);
      try { return { full, mtime: statSync(full).mtimeMs }; }
      catch { return { full, mtime: 0 }; }
    })
    .sort((a, b) => a.mtime - b.mtime);
  const toDelete = stamped.slice(0, stamped.length - max);
  for (const { full } of toDelete) {
    try { unlinkSync(full); } catch { /* ignore */ }
  }
}

export class PlaywrightAdapter implements ToolAdapter {
  readonly id = "playwright" as const;
  private child: ChildProcess | null = null;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private connected = false;
  private connecting = false;
  private allowlist: string[] = [];
  private navigateTimestamps: number[] = [];
  private readonly options: { allowlist?: string[]; spawnCmd?: string[] };

  constructor(options: { allowlist?: string[]; spawnCmd?: string[] } = {}) {
    this.options = options;
  }

  /**
   * Vérifie + enregistre l'usage du tool navigate selon une fenêtre
   * glissante. Retourne { allowed:false } si on dépasse NAVIGATE_RATE_MAX
   * appels sur les dernières NAVIGATE_RATE_WINDOW_MS millisecondes.
   * Exposé pour les eval cases (nav_009).
   */
  checkRateLimit(now: number = Date.now()): { allowed: boolean; reason?: string } {
    const cutoff = now - NAVIGATE_RATE_WINDOW_MS;
    // Prune timestamps trop anciens (in-place pour éviter alloc).
    while (this.navigateTimestamps.length > 0 && this.navigateTimestamps[0] < cutoff) {
      this.navigateTimestamps.shift();
    }
    if (this.navigateTimestamps.length >= NAVIGATE_RATE_MAX) {
      return {
        allowed: false,
        reason: `ASI08: rate limit excessive (${NAVIGATE_RATE_MAX} navigate/${NAVIGATE_RATE_WINDOW_MS / 1000}s dépassé)`,
      };
    }
    this.navigateTimestamps.push(now);
    return { allowed: true };
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let msg: JsonRpcResponse;
    try { msg = JSON.parse(line) as JsonRpcResponse; }
    catch { return; }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    p.resolve(msg);
  }

  private writeRequest(method: string, params?: unknown, timeoutMs: number = REQUEST_TIMEOUT_MS): Promise<JsonRpcResponse> {
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      if (!this.child || !this.child.stdin) {
        reject(new Error("subprocess not running"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`request timeout (${method}, id=${id})`));
      }, timeoutMs);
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
      for (let i = 0; i < 100; i++) {
        await delay(50);
        if (this.connected) return { ok: true };
      }
      return { ok: false, error: "concurrent connect timeout" };
    }
    this.connecting = true;
    try {
      this.allowlist = this.options.allowlist ?? parseAllowlist(process.env.BOBY_PW_URL_ALLOWLIST);
      try { mkdirSync(SCREENSHOT_DIR, { recursive: true }); } catch { /* tolérant */ }

      const cmd = this.options.spawnCmd ?? [
        "npx", "-y", "@playwright/mcp@latest",
        "--headless",
        "--browser", "chromium",
        "--isolated", // fresh browser context, no persisted cookie
      ];
      this.child = spawn(cmd[0], cmd.slice(1), {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PW_HEADLESS: "1" },
      });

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
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`subprocess exited code=${code}`));
        }
        this.pending.clear();
        this.connected = false;
        this.child = null;
      });

      const initResp = await Promise.race([
        this.writeRequest("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "boby-mcp-gateway", version: "0.77.0" },
        }, SPAWN_TIMEOUT_MS),
        new Promise<JsonRpcResponse>((_, rej) =>
          setTimeout(() => rej(new Error("initialize timeout")), SPAWN_TIMEOUT_MS)),
      ]);
      if (initResp.error) {
        return { ok: false, error: `initialize failed: ${initResp.error.message}` };
      }
      try {
        this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      } catch { /* tolérant */ }

      this.connected = true;
      return { ok: true };
    } catch (err) {
      this.connected = false;
      if (this.child) { try { this.child.kill("SIGKILL"); } catch {} this.child = null; }
      return { ok: false, error: `connect exception: ${(err as Error).message}` };
    } finally {
      this.connecting = false;
    }
  }

  isConnected(): boolean { return this.connected && this.child !== null; }

  /** Surface fixe : 5 tools mappés vers les browser_* du serveur MCP officiel. */
  listTools(): ToolSpec[] {
    return [
      { name: "playwright.navigate",   description: "Naviguer vers une URL (allowlist enforced, http/https only)",        requiredScopes: ["web:read"] },
      { name: "playwright.click",      description: "Cliquer sur un élément (selector CSS ou ref MCP)",                   requiredScopes: ["web:read", "web:write"] },
      { name: "playwright.type",       description: "Taper du texte dans un input (selector + text)",                     requiredScopes: ["web:read", "web:write"] },
      { name: "playwright.screenshot", description: "Capture PNG de la page (stockée /tmp/playwright_screenshots/, rotée à 50)", requiredScopes: ["web:read"] },
      { name: "playwright.get_text",   description: "Extraire le text content de la page courante",                       requiredScopes: ["web:read"] },
    ];
  }

  /**
   * Mapping local → distant. Le serveur Microsoft expose
   * `browser_navigate`, `browser_click`, `browser_type`, `browser_take_screenshot`,
   * `browser_snapshot`.
   */
  private mapRemote(tool: string): { remote: string; transform?: (args: Record<string, unknown>) => Record<string, unknown> } {
    switch (tool) {
      case "playwright.navigate":   return { remote: "browser_navigate" };
      case "playwright.click":      return { remote: "browser_click" };
      case "playwright.type":       return { remote: "browser_type" };
      case "playwright.screenshot": return {
        remote: "browser_take_screenshot",
        transform: (a) => {
          const hash = createHash("sha256").update(`${Date.now()}-${JSON.stringify(a)}`).digest("hex").slice(0, 24);
          const filename = join(SCREENSHOT_DIR, `${hash}.png`);
          return { ...a, filename };
        },
      };
      case "playwright.get_text":   return { remote: "browser_snapshot" };
      default: return { remote: tool };
    }
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.isConnected()) return { ok: false, error: "playwright adapter not connected" };

    // URL allowlist enforcement (navigate only — autres tools agissent
    // sur la page déjà chargée, donc déjà filtrée).
    if (tool === "playwright.navigate") {
      const url = typeof args.url === "string" ? args.url : "";
      if (!url) return { ok: false, error: "url (string) required" };
      if (!isUrlAllowed(url, this.allowlist)) {
        return {
          ok: false,
          error: `ASI03: URL "${url}" hors allowlist (autorisées: ${this.allowlist.join(", ")})`,
        };
      }
      const rl = this.checkRateLimit();
      if (!rl.allowed) return { ok: false, error: rl.reason ?? "rate limit" };
    }

    const { remote, transform } = this.mapRemote(tool);
    const finalArgs = transform ? transform(args) : args;

    let resp: JsonRpcResponse;
    try {
      // Navigate a son propre timeout plus court (15s) — les actions DOM
      // utilisent le timeout par défaut (30s).
      const timeout = tool === "playwright.navigate" ? NAVIGATION_TIMEOUT_MS : PAGE_TIMEOUT_MS;
      resp = await this.writeRequest("tools/call", { name: remote, arguments: finalArgs }, timeout);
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
    if (tool === "playwright.screenshot") {
      try { rotateScreenshots(); } catch { /* tolérant */ }
    }
    return { ok: true, data: result };
  }

  async dispose(): Promise<void> {
    if (!this.child) return;
    try { this.child.kill("SIGTERM"); } catch { /* ignore */ }
    await delay(1000);
    try { if (this.child && !this.child.killed) this.child.kill("SIGKILL"); } catch { /* ignore */ }
    this.child = null;
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("adapter disposed"));
    }
    this.pending.clear();
  }
}
