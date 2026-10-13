// P2 v1 — Tests du pont débat → consensus/anonymisation.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  opinionsFromMessages,
  buildConsensusReport,
  consensusBanner,
  anonymizedRound,
  type MsgLike,
} from "./debate_consensus.ts";

const msgs: MsgLike[] = [
  { author_id: "claude", author_name: "Claude", content: "Oui je recommande, favorable.", status: "done" },
  { author_id: "codex", author_name: "Codex", content: "D'accord, c'est judicieux.", status: "done" },
  { author_id: "gemini", author_name: "Gemini", content: "Non, je déconseille, risqué.", status: "done" },
  { author_id: "qwen", author_name: "Qwen", content: "", status: "done" }, // vide → ignoré
  { author_id: "grok", author_name: "Grok", content: "indispo", status: "error" }, // non-done → ignoré
];

describe("opinionsFromMessages", () => {
  it("ignore les messages vides ou non-done, dérive la stance", () => {
    const ops = opinionsFromMessages(msgs);
    assert.equal(ops.length, 3);
    const byId = Object.fromEntries(ops.map((o) => [o.agentId, o.verdict]));
    assert.equal(byId.claude, "pour");
    assert.equal(byId.codex, "pour");
    assert.equal(byId.gemini, "contre");
  });
});

describe("buildConsensusReport + banner", () => {
  it("classe en majoritaire (2 pour / 1 contre) avec dissensus", () => {
    const report = buildConsensusReport(msgs);
    assert.equal(report.tier, "majority");
    assert.equal(report.majorityVerdict, "pour");
    assert.deepEqual(report.dissentingAgents, ["gemini"]);
    assert.match(consensusBanner(report), /Consensus du council/);
    assert.match(consensusBanner(report), /🟡/);
  });

  it("classe deux verdicts FAUX explicites en consensus unanime contre", () => {
    const report = buildConsensusReport([
      {
        author_id: "claude",
        author_name: "Claude",
        content: "FAUX — je recommande plutôt l'option B, qui est judicieuse.",
        status: "done",
      },
      {
        author_id: "codex",
        author_name: "Codex",
        content: "FAUX : l'option A est risquée et je la déconseille.",
        status: "done",
      },
    ]);
    assert.equal(report.tier, "unanimous");
    assert.equal(report.majorityVerdict, "contre");
    assert.deepEqual(report.distribution, { contre: 2 });
    assert.doesNotMatch(consensusBanner(report), /Pas de consensus/iu);
  });
});

describe("anonymizedRound (Chatham House)", () => {
  it("produit un bloc sans les noms d'agents réels", () => {
    const { text, map } = anonymizedRound(msgs, { seed: "fixe" });
    assert.match(text, /Avis [A-Z]/);
    assert.doesNotMatch(text, /claude|codex|gemini/i);
    // la map de réattribution garde le lien (audit), jamais exposée aux IA.
    assert.equal(Object.keys(map.reverse).length, 3);
  });
});
