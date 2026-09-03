// PR-A v0.85.1 — Chargement BOBY_AGENT_CONTEXT.md (préambule système du council).
//
// Lit BOBY_AGENT_CONTEXT.md à la racine du repo au premier appel et le cache
// en mémoire. Re-load via reloadBobyContext() (exposé par /api/admin/reload-context).
// Fallback hardcodé si fichier absent (zero downtime).
//
// Toggle via settings("boby_context.enabled") — default true.

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { db } from "../db.ts";
import { getCyberContextForInjection } from "./cyber_context.ts";

const SETTING_KEY = "boby_context.enabled";
const VERBOSITY_KEY = "boby_context.verbosity"; // "compact" | "standard" | "extended"

const FALLBACK_HARDCODED = `# Préambule système boby (fallback hardcodé — BOBY_AGENT_CONTEXT.md absent)

Tu es une IA du council boby, OS IA personnel développé par Bibi. Tes pairs répondent en parallèle.

## Règles non négociables
- Zéro flatterie / invention / hedging
- Vérification avant assertion technique
- Réponses directes français abrégé, single bloc copy-pasteable
- JAMAIS modifier src/server/safety/* (verrou ASI01)
- .env jamais exposé / commit

## 4 principes Karpathy 2026
1. Think Before Coding — state assumptions, push back if confused
2. Simplicity First — minimum code, pas d'abstractions speculatives
3. Surgical Changes — touche seulement le nécessaire
4. Goal-Driven Execution — critères mesurables, loop autonome
`;

interface CacheEntry {
  text: string;
  source: "file" | "fallback";
  loaded_at: string;
  bytes: number;
}

let cache: CacheEntry | null = null;
let contextPathOverride: string | null = null;

function contextPath(): string {
  // Le worktree peut différer du process cwd ; on retombe sur cwd uniquement.
  return contextPathOverride ?? resolve(process.cwd(), "BOBY_AGENT_CONTEXT.md");
}

function readFromDisk(): CacheEntry {
  const p = contextPath();
  if (!existsSync(p)) {
    return {
      text: FALLBACK_HARDCODED,
      source: "fallback",
      loaded_at: new Date().toISOString(),
      bytes: FALLBACK_HARDCODED.length,
    };
  }
  const raw = readFileSync(p, "utf8");
  return {
    text: raw,
    source: "file",
    loaded_at: new Date().toISOString(),
    bytes: raw.length,
  };
}

export function loadBobyContext(): string {
  if (!cache) cache = readFromDisk();
  return cache.text;
}

export function reloadBobyContext(): CacheEntry {
  cache = readFromDisk();
  return cache;
}

export function getBobyContextMeta(): CacheEntry {
  if (!cache) cache = readFromDisk();
  return cache;
}

export function isBobyContextEnabled(): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key=?").get(SETTING_KEY) as
    | { value?: string }
    | undefined;
  if (!row?.value) return true; // default ON
  return row.value === "true" || row.value === "1";
}

export function setBobyContextEnabled(enabled: boolean): void {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    SETTING_KEY,
    enabled ? "true" : "false",
  );
}

export type Verbosity = "compact" | "standard" | "extended";

export function getVerbosity(): Verbosity {
  const row = db.prepare("SELECT value FROM settings WHERE key=?").get(VERBOSITY_KEY) as
    | { value?: string }
    | undefined;
  if (row?.value === "compact" || row?.value === "extended") return row.value;
  return "standard";
}

export function setVerbosity(v: Verbosity): void {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(VERBOSITY_KEY, v);
}

/**
 * Renvoie le préambule à injecter, ou "" si toggle off.
 * Verbosity "compact" tronque aux 2 premières sections (règles + Karpathy).
 * "extended" laisse tel quel + ajoute un footer "exemples concrets".
 */
export function getBobyContextForInjection(): string {
  if (!isBobyContextEnabled()) return "";
  const full = loadBobyContext();
  const v = getVerbosity();
  if (v === "compact") {
    // Garde l'intro + règles + Karpathy ; coupe le reste pour viser ~200 tokens
    const idx = full.indexOf("## HIÉRARCHIE D'AUTORITÉ");
    return idx > 0 ? full.slice(0, idx).trim() : full;
  }
  if (v === "extended") {
    return (
      full +
      `\n\n## Exemples concrets de réponse attendue\n` +
      `- Question "version Node ?" → "Node 22.18.0 (engines.node du package.json), confirmé."\n` +
      `- Question floue → "non vérifié dans contexte" plutôt que invention.\n`
    );
  }
  return full;
}

/**
 * Prepend le contexte boby à un system prompt existant. No-op si tout est off.
 * Compose : base global (BOBY_AGENT_CONTEXT.md, si toggle ON) + MODE CYBER (gaté, "" sauf si
 * cyber_mode.enabled=true). Le cyber n'est JAMAIS injecté tant que Bibi ne l'active pas.
 */
export function withBobyContextPrefix(systemPrompt: string): string {
  const prefix = [getBobyContextForInjection(), getCyberContextForInjection()]
    .filter(Boolean)
    .join("\n\n---\n\n");
  if (!prefix) return systemPrompt;
  if (!systemPrompt) return prefix;
  return `${prefix}\n\n---\n\n${systemPrompt}`;
}

export function _setContextPathForTest(path: string | null): void {
  contextPathOverride = path;
  cache = null;
}

export function _resetCacheForTest(): void {
  cache = null;
}
