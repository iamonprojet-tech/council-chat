// Spec 025 §3.4 étape 3 (M16) : `GET /user` avec le credential d'écriture qui servira à l'appel. Identifiant GitHub
// numérique, login, identifiant et version du credential doivent égaler ceux de l'enveloppe, sinon `compte_change`.
import { sha256Canonical } from "../continuity/canonical.ts";
import type { EnvelopeInput } from "./envelope.ts";
import type { KindReadClient, TransportResponse } from "./kinds/types.ts";

export type GithubAccount = EnvelopeInput["account"];

/** Limite de débit primaire ou secondaire (docs.github.com, « Rate limits for the REST API ») : quota épuisé, `Retry-After`, ou
 *  message de limite ; indisponibilité passagère, jamais un refus du credential (constat Codex P2). */
const rateLimited = (r: TransportResponse): boolean => r.headers["x-ratelimit-remaining"] === "0" || r.headers["retry-after"] !== undefined
  || /rate limit/i.test(String((r.body as { message?: unknown } | null | undefined)?.message ?? ""));

/** 401, ou 403 hors limite de débit : credential refusé par GitHub, donc compte changé ; toute autre anomalie : inconnu. */
export async function readGithubAccount(credential: { credential_id: string; version: number }, read: KindReadClient):
  Promise<GithubAccount | "compte_change" | "inconnu"> {
  try {
    const r = await read.get("/user");
    if (r.status === 401 || (r.status === 403 && !rateLimited(r))) return "compte_change";
    const u = r.body as { id?: unknown; login?: unknown } | null;
    if (r.status !== 200 || !Number.isSafeInteger(u?.id) || typeof u?.login !== "string") return "inconnu";
    return { provider: "github", github_user_id: u.id as number, login: u.login, credential_id: credential.credential_id,
      credential_version: credential.version };
  } catch { return "inconnu"; }
}

export const compareGithubAccount = (frozen: GithubAccount, live: GithubAccount | "compte_change" | "inconnu"):
  "compatible" | "compte_change" | "inconnu" =>
  typeof live === "string" ? live : sha256Canonical(frozen) === sha256Canonical(live) ? "compatible" : "compte_change";
