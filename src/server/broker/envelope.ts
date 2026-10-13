// Spec 025 §2.3 : enveloppe de l'effet exact, reconstruite champ par champ (aucun champ inconnu n'y entre)
// puis hachée en JSON canonique, sans normalisation Unicode : un octet changé change l'empreinte.
import { canonicalJson, sha256Canonical, type JsonValue } from "../continuity/canonical.ts";

type Obj = Record<string, JsonValue>;
export interface EnvelopeInput {
  kind: string; kind_version: number;
  account: { provider: string; github_user_id: number; login: string; credential_id: string; credential_version: number };
  target: Obj; payload: Obj; origin: Obj; simulation: boolean; render_version: number;
  window: { not_before: string; not_after: string } | null;
}

const fail = (field: string): never => { throw new Error(`enveloppe: ${field} invalide`); };
const text = (v: unknown, f: string): string => (typeof v === "string" && v !== "" ? v : fail(f));
const int = (v: unknown, f: string): number => (Number.isSafeInteger(v) && (v as number) >= 1 ? (v as number) : fail(f));
const obj = (v: unknown, f: string): Obj =>
  (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : fail(f));

export function buildEnvelope(input: EnvelopeInput): Obj {
  const a = obj(input.account, "account");
  const w = input.window === null ? null : obj(input.window, "window");
  const envelope: Obj = {
    v: 1,
    kind: text(input.kind, "kind"),
    kind_version: int(input.kind_version, "kind_version"),
    account: {
      provider: text(a.provider, "account.provider"),
      github_user_id: int(a.github_user_id, "account.github_user_id"),
      login: text(a.login, "account.login"),
      credential_id: text(a.credential_id, "account.credential_id"),
      credential_version: int(a.credential_version, "account.credential_version"),
    },
    target: obj(input.target, "target"),
    payload: obj(input.payload, "payload"),
    origin: obj(input.origin, "origin"),
    simulation: typeof input.simulation === "boolean" ? input.simulation : fail("simulation"),
    render_version: int(input.render_version, "render_version"),
    window: w === null ? null : { not_before: text(w.not_before, "window"), not_after: text(w.not_after, "window") },
  };
  canonicalJson(envelope); // nombres finis, aucun cycle, aucun objet non simple
  return envelope;
}

export const envelopeHash = (input: EnvelopeInput): string => sha256Canonical(buildEnvelope(input));
