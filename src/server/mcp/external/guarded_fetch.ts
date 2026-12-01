// Requête HTTP sortante gardée : pour l'annuaire public et toute la découverte
// d'autorisation (adresses lues chez un tiers = données non fiables).
// https obligatoire, adresse publique (garde SSRF), aucune redirection suivie,
// délai et taille bornés. `allowInternal` + `fetchImpl` : RÉSERVÉS aux tests,
// jamais activés par le code de production.

import { readResponseTextCapped } from "./client.ts";
import { assertPublicHttpUrl } from "./ssrf_guard.ts";

export interface GuardDeps {
  allowInternal?: boolean;
  fetchImpl?: typeof fetch;
}

export interface GuardedResponse {
  status: number;
  headers: Headers;
  text: string;
}

export async function assertGuardedUrl(url: string, deps: GuardDeps = {}): Promise<void> {
  if (!deps.allowInternal && !/^https:\/\//i.test(url)) throw new Error("adresse https requise");
  await assertPublicHttpUrl(url, { allowInternal: deps.allowInternal });
}

export async function guardedFetch(
  url: string,
  init: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number } = {},
  deps: GuardDeps = {},
): Promise<GuardedResponse> {
  await assertGuardedUrl(url, deps);
  const res = await (deps.fetchImpl ?? fetch)(url, {
    method: init.method ?? "GET",
    headers: init.headers,
    body: init.body,
    redirect: "manual", // une redirection = autre adresse non vérifiée : refusée
    signal: AbortSignal.timeout(init.timeoutMs ?? 8_000),
  });
  if (res.status >= 300 && res.status < 400) throw new Error("redirection refusée");
  const text = await readResponseTextCapped(res, init.maxBytes ?? 256 * 1024);
  return { status: res.status, headers: res.headers, text };
}

/** JSON objet ou null (corps non JSON, tableau, scalaire). */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
