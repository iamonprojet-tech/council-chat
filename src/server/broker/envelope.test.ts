// T-ENV-1 et T-ENV-2 (spec 025 §2.3).
import { strict as assert } from "node:assert";
import { it } from "node:test";
import { buildEnvelope, envelopeHash, type EnvelopeInput } from "./envelope.ts";

const base = (): EnvelopeInput => ({
  kind: "github.pr_comment", kind_version: 1,
  account: { provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_1", credential_version: 3 },
  target: { repo_id: 7, pr_node_id: "PR_x", head_sha: "a".repeat(40) },
  payload: { repo: "o/r", pr_number: 221, body: "Bonjour é" },
  origin: { kind: "bot", user_id: "u1", guard_level: "normal" },
  simulation: false, render_version: 1, window: null,
});
const mutated = (f: (e: Record<string, any>) => unknown): EnvelopeInput => { const e = base(); f(e); return e; };
const reversed = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v);

it("T-ENV-1 : même empreinte quel que soit l'ordre des clés", () => {
  assert.equal(envelopeHash(reversed(base()) as EnvelopeInput), envelopeHash(base()));
});

it("T-ENV-2 : un octet changé dans chaque champ change l'empreinte", () => {
  const seen = new Set([envelopeHash(base())]);
  for (const f of [
    (e: Record<string, any>) => (e.payload.body = "Bonjour é"), // même rendu, autres octets : aucune normalisation
    (e: Record<string, any>) => (e.target.head_sha = `b${"a".repeat(39)}`),
    (e: Record<string, any>) => (e.account.github_user_id = 43),
    (e: Record<string, any>) => (e.account.credential_version = 4),
    (e: Record<string, any>) => (e.origin.kind = "chat"),
    (e: Record<string, any>) => (e.simulation = true),
    (e: Record<string, any>) => (e.render_version = 2),
    (e: Record<string, any>) => (e.window = { not_before: "2026-10-13T10:00:00Z", not_after: "2026-10-13T10:30:00Z" }),
  ]) {
    const h = envelopeHash(mutated(f));
    assert.ok(!seen.has(h), "empreinte inchangée");
    seen.add(h);
  }
});

it("refuse les champs mal typés ; un champ inconnu n'entre pas dans l'enveloppe", () => {
  for (const f of [(e: Record<string, any>) => (e.simulation = 0), (e: Record<string, any>) => (e.kind = ""),
    (e: Record<string, any>) => (e.account.github_user_id = 0), (e: Record<string, any>) => (e.render_version = 1.5),
    (e: Record<string, any>) => (e.payload.n = NaN), (e: Record<string, any>) => (e.target = [])]) {
    assert.throws(() => envelopeHash(mutated(f)));
  }
  assert.equal("injected" in buildEnvelope({ ...base(), injected: 1 } as EnvelopeInput), false);
});
