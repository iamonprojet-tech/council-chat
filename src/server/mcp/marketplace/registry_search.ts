// Recherche dans l'annuaire public des serveurs d'outils pour IA (registre MCP).
// Interrogé par le serveur Boby uniquement. Réponse = donnée non fiable : forme
// validée, champs inconnus ignorés, longueurs bornées, seuls les services
// joignables en https (streamable-http) sont gardés. Données du registre : CC0.

import { guardedFetch, parseJsonObject, type GuardDeps } from "../external/guarded_fetch.ts";

const REGISTRY_BASE = "https://registry.modelcontextprotocol.io";
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 50;
const PAGE_SIZE = 30;

export interface RegistryHit {
  name: string;
  title: string;
  description: string;
  url: string;
  website_url: string | null;
  needs_key: boolean;
}
export type RegistrySearchResult =
  | { ok: true; hits: RegistryHit[]; next_cursor: string | null }
  | { ok: false; offline: true };

const cache = new Map<string, { at: number; value: RegistrySearchResult }>();
let queue: Promise<unknown> = Promise.resolve(); // une requête à la fois vers l'annuaire

export function _resetRegistryCacheForTest(): void {
  cache.clear();
}

// eslint-disable-next-line no-control-regex
const clean = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");

function httpsUrl(v: unknown): string | null {
  const s = clean(v, 300);
  if (!s || /[{}]/.test(s)) return null; // gabarit à variables : non connectable tel quel
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

export function parseRegistryEntries(body: unknown): RegistryHit[] {
  const list = (body as { servers?: unknown } | null)?.servers;
  if (!Array.isArray(list)) return [];
  const hits: RegistryHit[] = [];
  for (const item of list) {
    const server = (item as { server?: Record<string, unknown> } | null)?.server;
    if (!server || typeof server !== "object" || !Array.isArray(server.remotes)) continue;
    const name = clean(server.name, 80);
    if (!name) continue;
    for (const r of server.remotes as Array<Record<string, unknown> | null>) {
      if (!r || r.type !== "streamable-http") continue;
      const url = httpsUrl(r.url);
      if (!url) continue;
      const headers = Array.isArray(r.headers) ? (r.headers as Array<{ isSecret?: unknown } | null>) : [];
      hits.push({
        name,
        title: clean(server.title, 80) || name,
        description: clean(server.description, 300),
        url,
        website_url: httpsUrl(server.websiteUrl),
        needs_key: headers.some((h) => h?.isSecret === true),
      });
      break;
    }
  }
  return hits;
}

export async function searchRegistry(
  q: string,
  cursor: string | undefined,
  deps: GuardDeps & { base?: string } = {},
): Promise<RegistrySearchResult> {
  const key = `${q}\u0000${cursor ?? ""}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const run = async (): Promise<RegistrySearchResult> => {
    try {
      const qs = new URLSearchParams({ search: q, limit: String(PAGE_SIZE), version: "latest" });
      if (cursor) qs.set("cursor", cursor);
      const res = await guardedFetch(`${deps.base ?? REGISTRY_BASE}/v0.1/servers?${qs}`, {
        headers: { accept: "application/json" },
        maxBytes: 1024 * 1024,
      }, deps);
      const body = res.status === 200 ? parseJsonObject(res.text) : null;
      if (!body) return { ok: false, offline: true };
      const next = clean((body.metadata as { nextCursor?: unknown } | undefined)?.nextCursor, 300);
      return { ok: true, hits: parseRegistryEntries(body), next_cursor: next || null };
    } catch {
      return { ok: false, offline: true };
    }
  };
  const result = queue.then(run, run) as Promise<RegistrySearchResult>;
  queue = result;
  const value = await result;
  if (value.ok) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}
