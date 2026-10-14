// Spec 025 PR 2 : type `test.noop`, sans appel ni écriture, inscrit au registre seulement sous NODE_ENV=test.
import { sha256Canonical } from "../../continuity/canonical.ts";
import { checkText } from "../text_policy.ts";
import type { EffectKind } from "./types.ts";

export const TEST_NOOP: EffectKind<{ note: string }, { ref: string }> = {
  id: "test.noop", version: 1, capabilities: [], operationClass: "REPLAY_SAFE", standingRuleEligible: false, reads: [], write: /(?!)/,
  parsePayload(raw) {
    const note = (raw as { note?: unknown } | null)?.note;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== 1 || typeof note !== "string" || note.length > 200) throw new Error("test.noop: charge invalide");
    return { note };
  },
  resolveTarget: async () => ({ ref: "noop" }),
  frozenTarget: (t) => ({ ref: t.ref }), dedupKey: (p, t) => sha256Canonical({ kind: "test.noop", ref: t.ref, note: p.note }),
  preview: (p) => ({ texte: p.note }), textChecks: (p) => checkText(p.note), revalidate: async () => "compatible",
  execute: async () => ({ status: 200, headers: {} }), interpret: () => "succes",
  presence: async () => ({ kind: "absence_observee" }), postCheck: async () => "conforme",
};
