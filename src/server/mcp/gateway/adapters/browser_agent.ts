// v0.97 — Browser Agent Adapter (Stagehand + Browserbase).
//
// Agent browser SÉMANTIQUE : 1 tool universel `browser.semantic_action`.
// Stagehand traduit goal→clicks via LLM vision. Chaque run = session fresh
// dans Browserbase cloud (pas de cookies persistés au repos → ToS-safe).
//
// Garde-fous DURS :
//   - Session fresh par appel : Browserbase cloud browser, pas de local
//     display server, pas de storage persistant.
//   - Allowlist domaines via BOBY_BROWSER_AGENT_ALLOWED_DOMAINS
//     (default deny). Blocklist hardcoded : chase.com, paypal.com, gmail.com.
//   - max_steps default 20, hard cap 50.
//   - Timeout 5 min par action semantic.
//   - Screenshots → /tmp/browser_agent_screenshots/<hash>.png, rotation 50.
//   - Credentials jamais en clair dans args : résolution upstream via
//     resolveCredsRef (projects/helpers.ts) avant dispatch.

import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const ACTION_TIMEOUT_MS = 300_000; // 5 min
const SCREENSHOT_DIR = "/tmp/browser_agent_screenshots";
const SCREENSHOT_MAX_FILES = 50;
const DEFAULT_MAX_STEPS = 20;
const HARD_MAX_STEPS = 50;

const HARDCODED_BLOCKLIST = ["chase.com", "paypal.com", "gmail.com"];

// Types minimum-viable pour Stagehand (import dynamique pour rester
// loadable même si le package n'est pas installé en CI/unit).
interface StagehandPageLike {
  goto(url: string): Promise<void>;
  screenshot(opts?: { path?: string; type?: string }): Promise<Buffer>;
  url(): string;
}

interface StagehandLike {
  init(): Promise<void>;
  context: {
    pages(): StagehandPageLike[];
    activePage?(): StagehandPageLike;
  };
  act(
    instruction: string,
    opts?: { timeout?: number; page?: StagehandPageLike },
  ): Promise<StagehandActResult>;
  close(): Promise<void>;
}

interface StagehandActResult {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

interface StagehandConstructor {
  new (opts: {
    apiKey: string;
    env: "BROWSERBASE" | "LOCAL";
    [key: string]: unknown;
  }): StagehandLike;
}

export interface BrowserAgentAdapterOptions {
  /** Injection pour tests : factory qui retourne un mock Stagehand. */
  stagehandFactory?: (config: {
    apiKey: string;
    projectId: string;
    env: "BROWSERBASE" | "LOCAL";
  }) => Promise<StagehandLike>;
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Rotation simple : on garde les N plus récents. */
export function rotateScreenshots(dir: string, max: number): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const files = entries
    .filter((n) => n.endsWith(".png"))
    .map((n) => {
      const full = join(dir, n);
      try {
        return { full, mtimeMs: statSync(full).mtimeMs };
      } catch {
        return { full, mtimeMs: 0 };
      }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const f of files.slice(max)) {
    try {
      unlinkSync(f.full);
    } catch {
      /* ignore */
    }
  }
}

function resolveAllowlist(): string[] {
  const raw = process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS;
  if (raw && raw.trim().length > 0) {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function hostnameMatchesBlocklist(hostname: string): boolean {
  const h = hostname.toLowerCase();
  for (const blocked of HARDCODED_BLOCKLIST) {
    if (h === blocked || h.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

function hostnameMatchesAllowlist(hostname: string, allowlist: string[]): boolean {
  if (allowlist.length === 1 && allowlist[0] === "*") return true;
  const h = hostname.toLowerCase();
  for (const pattern of allowlist) {
    const p = pattern.toLowerCase();
    if (p === "*") return true;
    if (p.startsWith("*.")) {
      const base = p.slice(2);
      if (h === base || h.endsWith(`.${base}`)) return true;
    } else if (h === p) {
      return true;
    }
  }
  return false;
}

export function isUrlAllowed(url: string): { allowed: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { allowed: false, reason: "url_not_http_https" };
  }
  const host = parsed.hostname.toLowerCase();
  if (hostnameMatchesBlocklist(host)) {
    return { allowed: false, reason: `url_blocked ASI03: ${host}` };
  }
  const allowlist = resolveAllowlist();
  if (!hostnameMatchesAllowlist(host, allowlist)) {
    return { allowed: false, reason: `url_not_allowlisted ASI03: ${host}` };
  }
  return { allowed: true };
}

export class BrowserAgentAdapter implements ToolAdapter {
  readonly id = "browser_agent" as const;
  private apiKey: string | null = null;
  private projectId: string | null = null;
  private connected = false;
  private allowlist: string[] = [];
  private opts: BrowserAgentAdapterOptions;

  constructor(opts: BrowserAgentAdapterOptions = {}) {
    this.opts = opts;
  }

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.BROWSERBASE_API_KEY;
    const pid = process.env.BROWSERBASE_PROJECT_ID;
    if (!key) {
      this.connected = false;
      return { ok: false, error: "BROWSERBASE_API_KEY missing in environment" };
    }
    if (!pid) {
      this.connected = false;
      return { ok: false, error: "BROWSERBASE_PROJECT_ID missing in environment" };
    }
    // Le SDK Stagehand est temporairement retiré des dépendances : sa chaîne
    // transitive contient des vulnérabilités sans version corrigée compatible.
    // Les tests injectent un fake ; la production reste fail-closed jusqu'à une
    // version upstream assainie ou un transport distant sandboxé.
    if (!this.opts.stagehandFactory) {
      this.connected = false;
      return {
        ok: false,
        error: "browser_agent désactivé : SDK Stagehand en quarantaine sécurité",
      };
    }
    this.apiKey = key;
    this.projectId = pid;
    this.allowlist = resolveAllowlist();
    try {
      // 0700 : les captures peuvent être sensibles ; on interdit l'accès aux
      // autres users locaux (audit sécu 2026-06-15, F11). chmod aussi pour un
      // dossier préexistant créé avant ce durcissement.
      mkdirSync(SCREENSHOT_DIR, { recursive: true, mode: 0o700 });
      chmodSync(SCREENSHOT_DIR, 0o700);
    } catch {
      /* tolérant */
    }
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "browser.semantic_action",
        description:
          "Automatisation sémantique du navigateur via Stagehand + Browserbase. " +
          "Fournis un objectif en langage naturel et une URL cible ; Stagehand traduit " +
          "l'objectif en clics, saisies et attentes grâce à la vision LLM. " +
          "Chaque appel ouvre une session navigateur cloud neuve (aucun cookie persistant).",
        requiredScopes: ["browser:interact"],
      },
    ];
  }

  private async loadStagehand(config: {
    apiKey: string;
    projectId: string;
    env: "BROWSERBASE" | "LOCAL";
  }): Promise<StagehandLike> {
    if (this.opts.stagehandFactory) {
      return this.opts.stagehandFactory(config);
    }
    const mod = (await import("@browserbasehq/stagehand" as string)) as {
      Stagehand?: StagehandConstructor;
      default?: { Stagehand?: StagehandConstructor };
    };
    const StagehandCtor = mod.Stagehand ?? mod.default?.Stagehand;
    if (!StagehandCtor) {
      throw new Error("Stagehand constructor not found in @browserbasehq/stagehand");
    }
    // Stagehand v3 : la clé Browserbase est project-scoped ; `projectId`
    // n'est plus une option constructeur. On garde sa validation en amont pour
    // compatibilité de configuration Boby, sans envoyer d'option obsolète.
    return new StagehandCtor({ apiKey: config.apiKey, env: config.env });
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "browser.semantic_action") {
      return { ok: false, error: `unknown tool "${tool}" for browser_agent adapter` };
    }
    if (!this.connected || !this.apiKey || !this.projectId) {
      return { ok: false, error: "browser_agent adapter not connected" };
    }

    const goal = typeof args.goal === "string" ? args.goal : "";
    const targetUrl = typeof args.target_url === "string" ? args.target_url : "";
    const instructions = typeof args.instructions === "string" ? args.instructions : undefined;
    const maxStepsRaw = typeof args.max_steps === "number" ? args.max_steps : DEFAULT_MAX_STEPS;
    const maxSteps = Math.min(HARD_MAX_STEPS, Math.max(1, maxStepsRaw));

    if (!goal) {
      return { ok: false, error: "goal (string) required" };
    }
    if (!targetUrl) {
      return { ok: false, error: "target_url (string) required" };
    }

    const urlCheck = isUrlAllowed(targetUrl);
    if (!urlCheck.allowed) {
      return { ok: false, error: urlCheck.reason ?? "url_not_allowed" };
    }

    let stagehand: StagehandLike | null = null;
    const screenshots: string[] = [];
    let stepsTaken = 0;
    let finalUrl = "";
    let resultText = "";

    try {
      stagehand = await this.loadStagehand({
        apiKey: this.apiKey,
        projectId: this.projectId,
        env: "BROWSERBASE",
      });

      await stagehand.init();
      const page = stagehand.context.activePage?.() ?? stagehand.context.pages()[0];
      if (!page) throw new Error("Stagehand v3 n'a créé aucune page active");

      // Fix cross-audit agy : interception réseau au niveau page AVANT
      // toute action. Bloque les requêtes vers domaines hors-allowlist
      // pendant act() — sinon le LLM peut rediriger vers attacker.com,
      // saisir des credentials, exfiltrer. page.route("**/*") attrape TOUT.
      try {
        const pageWithRoute = page as unknown as {
          route?: (
            pattern: string,
            handler: (route: { request: () => { url: () => string }; abort: () => Promise<void>; continue: () => Promise<void> }) => Promise<void>,
          ) => Promise<void>;
        };
        if (typeof pageWithRoute.route === "function") {
          await pageWithRoute.route("**/*", async (route) => {
            try {
              const reqUrl = route.request().url();
              const check = isUrlAllowed(reqUrl);
              if (!check.allowed) {
                await route.abort();
                return;
              }
              await route.continue();
            } catch {
              try { await route.abort(); } catch { /* ignore */ }
            }
          });
        }
      } catch {
        // Si page.route n'est pas dispo (Stagehand mock test), on continue —
        // mais le post-check finalUrl reste actif comme dernière ligne de défense.
      }

      // Fix cross-audit agy : maxSteps inopérant — Stagehand le supporte
      // selon version. Best-effort via setMaxSteps si exposé.
      try {
        const stagehandWithSteps = stagehand as unknown as { setMaxSteps?: (n: number) => void };
        if (typeof stagehandWithSteps.setMaxSteps === "function") {
          stagehandWithSteps.setMaxSteps(maxSteps);
        }
      } catch { /* mock test path */ }

      await page.goto(targetUrl);

      // Pre-action screenshot
      const preHash = sha256Hex(`pre|${targetUrl}|${Date.now()}`);
      const prePath = join(SCREENSHOT_DIR, `${preHash}.png`);
      await page.screenshot({ path: prePath, type: "png" });
      rotateScreenshots(SCREENSHOT_DIR, SCREENSHOT_MAX_FILES);
      screenshots.push(prePath);

      const combinedAction = instructions
        ? `${goal}\n\nInstructions: ${instructions}`
        : goal;

      // Stagehand semantic action avec timeout dur
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error("semantic_action_timeout_5min")), ACTION_TIMEOUT_MS);
      });
      let result: StagehandActResult;
      try {
        result = await Promise.race([
          stagehand.act(combinedAction, { timeout: ACTION_TIMEOUT_MS, page }),
          timeoutPromise,
        ]);
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      }

      stepsTaken = 1; // Stagehand gère les micro-steps en interne ; on compte 1 act()
      if (result && typeof result === "object") {
        resultText =
          typeof result.message === "string"
            ? result.message
            : JSON.stringify(result).slice(0, 2000);
      }

      finalUrl = page.url();

      // Post-action screenshot
      const postHash = sha256Hex(`post|${finalUrl}|${Date.now()}`);
      const postPath = join(SCREENSHOT_DIR, `${postHash}.png`);
      await page.screenshot({ path: postPath, type: "png" });
      rotateScreenshots(SCREENSHOT_DIR, SCREENSHOT_MAX_FILES);
      screenshots.push(postPath);

      // Vérifier que l'URL finale reste autorisée
      const finalCheck = isUrlAllowed(finalUrl);
      if (!finalCheck.allowed) {
        return { ok: false, error: `final_url_blocked: ${finalCheck.reason}` };
      }

      return {
        ok: true,
        data: {
          steps_taken: stepsTaken,
          final_url: finalUrl,
          screenshots,
          result_text: resultText,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `browser_agent semantic action failed: ${msg.slice(0, 500)}`,
        data: {
          steps_taken: stepsTaken,
          final_url: finalUrl,
          screenshots,
          result_text: resultText,
        },
      };
    } finally {
      try {
        if (stagehand) await stagehand.close();
      } catch {
        /* ignore */
      }
    }
  }
}
