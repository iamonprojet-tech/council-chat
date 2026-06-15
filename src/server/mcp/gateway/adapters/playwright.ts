// PR77 — Playwright MCP adapter (4e adapter MCP, headless Chromium).
//
// Choix d'archi : on n'enrobe pas le serveur Microsoft `@playwright/mcp` en
// stdio JSON-RPC (cf. filesystem). On drive `playwright` directement depuis
// le process node. Avantages :
//   - URL allowlist enforced côté adapter (côté serveur on l'ignorerait).
//   - Pas de subprocess + JSON-RPC en plus, lifecycle plus simple.
//   - Lazy launch identique : Chromium démarre au 1er tools/call.
// Le contrat `ToolAdapter` reste respecté et le gateway passe son
// safetyVerdict() avant toute call (cf. safety.ts patterns PR77).
//
// Tools exposés : browser:navigate, browser:click, browser:type,
// browser:screenshot, browser:get_text.
//
// Garde-fous DURS :
//   - headless: true en toutes circonstances (pas de flag headed).
//   - URL allowlist par défaut : *.github.com, *.wikipedia.org,
//     *.stackoverflow.com. Override via BOBY_PW_URL_ALLOWLIST.
//   - Hors allowlist → ToolCallResult.error = "url_not_allowlisted ASI03".
//   - page navigation timeout 15s, action timeout 30s.
//   - Fresh context par adapter instance (pas de cookie persistant).
//   - Screenshots → /tmp/playwright_screenshots/<sha256>.png, rotation 50.
//
// Note : intégration au registry (adapter_registry.ts) faite séparément.
// routes.ts NE référence PAS encore cet adapter — wiring final reporté
// à PR77.1 après merge PR-ISO.

import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const NAV_TIMEOUT_MS = 15_000;
const ACTION_TIMEOUT_MS = 30_000;
const SCREENSHOT_DIR = "/tmp/playwright_screenshots";
const SCREENSHOT_MAX_FILES = 50;
const DEFAULT_ALLOWLIST = ["*.github.com", "*.wikipedia.org", "*.stackoverflow.com"];

// Types minimum-viable depuis playwright (on n'importe pas le package au top
// pour rester loadable même si playwright n'est pas installé en CI/unit).
interface BrowserLike {
  newContext(opts?: unknown): Promise<BrowserContextLike>;
  close(): Promise<void>;
}
interface BrowserContextLike {
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
}
interface PageLike {
  goto(url: string, opts?: { timeout?: number; waitUntil?: string }): Promise<unknown>;
  click(selector: string, opts?: { timeout?: number }): Promise<void>;
  fill(selector: string, text: string, opts?: { timeout?: number }): Promise<void>;
  screenshot(opts: { path: string; fullPage?: boolean }): Promise<Buffer>;
  textContent(selector: string, opts?: { timeout?: number }): Promise<string | null>;
  innerText(selector: string): Promise<string>;
  url(): string;
  close(): Promise<void>;
}

interface PlaywrightLike {
  chromium: { launch(opts: { headless: boolean }): Promise<BrowserLike> };
}

export interface PlaywrightAdapterOptions {
  /** Injection pour tests : factory qui retourne le namespace playwright. */
  playwrightFactory?: () => Promise<PlaywrightLike>;
}

/**
 * Convertit un pattern d'allowlist (ex `*.github.com`) en RegExp ancrée
 * sur le hostname. `*.github.com` match `github.com` ET `api.github.com`.
 */
function allowlistPatternToRegex(pattern: string): RegExp {
  const p = pattern.trim().toLowerCase();
  if (p.startsWith("*.")) {
    const base = p.slice(2).replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- domaine d'allowlist (config opérateur) avec metacaractères regex échappés ci-dessus → pas de ReDoS/injection.
    return new RegExp(`^([a-z0-9-]+\\.)*${base}$`);
  }
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- idem : pattern échappé, ancré ^...$.
  return new RegExp(`^${escaped}$`);
}

export function resolveAllowlist(): RegExp[] {
  const raw = process.env.BOBY_PW_URL_ALLOWLIST;
  const patterns = raw && raw.trim().length > 0
    ? raw.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWLIST;
  return patterns.map(allowlistPatternToRegex);
}

export function isUrlAllowed(url: string, allowlist: RegExp[]): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowlist.some((r) => r.test(host));
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Rotation simple : on garde les N plus récents. */
export function rotateScreenshots(dir: string, max: number): void {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  const files = entries
    .filter((n) => n.endsWith(".png"))
    .map((n) => {
      const full = join(dir, n);
      try { return { full, mtimeMs: statSync(full).mtimeMs }; }
      catch { return { full, mtimeMs: 0 }; }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const f of files.slice(max)) {
    try { unlinkSync(f.full); } catch { /* ignore */ }
  }
}

export class PlaywrightAdapter implements ToolAdapter {
  readonly id = "playwright" as const;
  private connected = false;
  private allowlist: RegExp[] = [];
  private browser: BrowserLike | null = null;
  private context: BrowserContextLike | null = null;
  private page: PageLike | null = null;
  private launching = false;
  private opts: PlaywrightAdapterOptions;

  constructor(opts: PlaywrightAdapterOptions = {}) {
    this.opts = opts;
  }

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    // connect() ne lance PAS Chromium (lazy au 1er call). On valide juste
    // qu'on peut résoudre l'allowlist et que le module playwright est
    // résoluble si on doit l'utiliser plus tard.
    this.allowlist = resolveAllowlist();
    try {
      // 0700 : captures potentiellement sensibles, interdites aux autres users
      // locaux (audit sécu 2026-06-15, F11) ; chmod couvre un dossier préexistant.
      mkdirSync(SCREENSHOT_DIR, { recursive: true, mode: 0o700 });
      chmodSync(SCREENSHOT_DIR, 0o700);
    } catch { /* tolérant */ }
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "browser:navigate",
        description: "Ouvre une URL (de l'allowlist) dans le navigateur headless",
        requiredScopes: ["browser:read"],
      },
      {
        name: "browser:click",
        description: "Clique sur un sélecteur CSS de la page courante",
        requiredScopes: ["browser:read", "browser:interact"],
      },
      {
        name: "browser:type",
        description: "Saisit du texte dans un champ (sélecteur CSS)",
        requiredScopes: ["browser:read", "browser:interact"],
      },
      {
        name: "browser:screenshot",
        description: "Capture un PNG de la page courante",
        requiredScopes: ["browser:read"],
      },
      {
        name: "browser:get_text",
        description: "Lit le texte (innerText) d'un sélecteur CSS (body par défaut)",
        requiredScopes: ["browser:read"],
      },
    ];
  }

  private async loadPlaywright(): Promise<PlaywrightLike> {
    if (this.opts.playwrightFactory) return this.opts.playwrightFactory();
    // Import dynamique : si pas installé, on retourne une error propre.
    const mod = await import("playwright" as string) as unknown as PlaywrightLike;
    return mod;
  }

  private async ensureLaunched(): Promise<{ ok: boolean; error?: string }> {
    if (this.page && this.browser) return { ok: true };
    if (this.launching) {
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 50));
        if (this.page && this.browser) return { ok: true };
      }
      return { ok: false, error: "concurrent launch timeout" };
    }
    this.launching = true;
    try {
      const pw = await this.loadPlaywright();
      this.browser = await pw.chromium.launch({ headless: true });
      this.context = await this.browser.newContext({
        // pas de storage, pas de geo, pas de permissions.
        acceptDownloads: false,
        bypassCSP: false,
      });
      this.page = await this.context.newPage();
      return { ok: true };
    } catch (err) {
      this.browser = null;
      this.context = null;
      this.page = null;
      return { ok: false, error: `playwright launch failed: ${(err as Error).message}` };
    } finally {
      this.launching = false;
    }
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.isConnected()) return { ok: false, error: "playwright adapter not connected" };
    const known = new Set([
      "browser:navigate", "browser:click", "browser:type",
      "browser:screenshot", "browser:get_text",
    ]);
    if (!known.has(tool)) return { ok: false, error: `unknown tool "${tool}" for playwright adapter` };

    // URL allowlist : enforce sur navigate. Les autres tools opèrent sur
    // la page courante — on relit page.url() pour confirmer qu'elle reste
    // sur un domaine allowlisté.
    if (tool === "browser:navigate") {
      const url = String(args.url ?? "");
      if (!url) return { ok: false, error: "url (string) required" };
      if (!isUrlAllowed(url, this.allowlist)) {
        return { ok: false, error: `url_not_allowlisted ASI03: ${url.slice(0, 200)}` };
      }
    }

    const launched = await this.ensureLaunched();
    if (!launched.ok) return { ok: false, error: launched.error ?? "launch failed" };
    const page = this.page!;

    try {
      switch (tool) {
        case "browser:navigate": {
          const url = String(args.url);
          await page.goto(url, { timeout: NAV_TIMEOUT_MS, waitUntil: "domcontentloaded" });
          return { ok: true, data: { url: page.url() } };
        }
        case "browser:click": {
          const selector = String(args.selector ?? "");
          if (!selector) return { ok: false, error: "selector (string) required" };
          // Vérifier qu'on est toujours sur l'allowlist.
          if (!isUrlAllowed(page.url(), this.allowlist)) {
            return { ok: false, error: `current_url_not_allowlisted ASI03` };
          }
          await page.click(selector, { timeout: ACTION_TIMEOUT_MS });
          return { ok: true, data: { clicked: selector } };
        }
        case "browser:type": {
          const selector = String(args.selector ?? "");
          const text = String(args.text ?? "");
          if (!selector) return { ok: false, error: "selector (string) required" };
          if (!isUrlAllowed(page.url(), this.allowlist)) {
            return { ok: false, error: `current_url_not_allowlisted ASI03` };
          }
          await page.fill(selector, text, { timeout: ACTION_TIMEOUT_MS });
          return { ok: true, data: { typed_into: selector, length: text.length } };
        }
        case "browser:screenshot": {
          if (!isUrlAllowed(page.url(), this.allowlist)) {
            return { ok: false, error: `current_url_not_allowlisted ASI03` };
          }
          const url = page.url();
          const hash = sha256Hex(`${url}|${Date.now()}`);
          const path = join(SCREENSHOT_DIR, `${hash}.png`);
          await page.screenshot({ path, fullPage: false });
          rotateScreenshots(SCREENSHOT_DIR, SCREENSHOT_MAX_FILES);
          return { ok: true, data: { path, url } };
        }
        case "browser:get_text": {
          if (!isUrlAllowed(page.url(), this.allowlist)) {
            return { ok: false, error: `current_url_not_allowlisted ASI03` };
          }
          const selector = String(args.selector ?? "body");
          const text = await page.innerText(selector);
          return { ok: true, data: { selector, text: text.slice(0, 10_000) } };
        }
        default:
          return { ok: false, error: `unreachable tool dispatch` };
      }
    } catch (err) {
      return { ok: false, error: `playwright call failed: ${(err as Error).message}` };
    }
  }

  async dispose(): Promise<void> {
    try { if (this.page) await this.page.close(); } catch { /* ignore */ }
    try { if (this.context) await this.context.close(); } catch { /* ignore */ }
    try { if (this.browser) await this.browser.close(); } catch { /* ignore */ }
    this.page = null;
    this.context = null;
    this.browser = null;
    this.connected = false;
  }
}
