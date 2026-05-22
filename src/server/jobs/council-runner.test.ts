// Tests pour council-runner.ts.
//
// Tests UNITAIRES (pas de vrai spawn claude/codex — trop lent + creds
// + coût) :
//   - parseVerdictJSON : robustesse au markdown autour, JSON malformé,
//     champs manquants, verdicts invalides.
//   - buildSessionSummary : agrégation des votes en 1 ligne lisible.
//   - formatCouncilForTelegram : formatage final pour Telegram.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-council-runner-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const {
  buildSessionSummary,
  formatCouncilForTelegram,
  parseVerdictJSON,
} = await import("./council-runner.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

describe("parseVerdictJSON", () => {
  it("parse un JSON propre PASS", () => {
    const raw = `{"verdict":"PASS","findings":[],"next_action":"merger"}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "PASS");
    assert.deepEqual(out.findings, []);
    assert.equal(out.nextAction, "merger");
  });

  it("parse avec markdown autour (cas réaliste LLM)", () => {
    const raw = `Voici mon verdict:\n\`\`\`json\n{"verdict":"WARN","findings":["x non testé"],"next_action":"ajouter test"}\n\`\`\`\nVoilà.`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "WARN");
    assert.deepEqual(out.findings, ["x non testé"]);
  });

  it("parse BLOCK avec multiple findings", () => {
    const raw = `{"verdict":"BLOCK","findings":["bug regex","sql injection","race condition"],"next_action":"rejeter"}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "BLOCK");
    assert.equal(out.findings.length, 3);
  });

  it("accepte nextAction (camelCase) en plus de next_action", () => {
    const raw = `{"verdict":"PASS","findings":[],"nextAction":"go"}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.nextAction, "go");
  });

  it("ERROR si pas de JSON dans la sortie", () => {
    const raw = "Désolé, je n'ai pas pu auditer.";
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "ERROR");
    assert.ok(out.findings[0]?.includes("pas de JSON"));
  });

  it("ERROR si JSON malformé", () => {
    const raw = `{"verdict": "PASS", findings: [unquoted}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "ERROR");
    assert.ok(out.findings[0]?.includes("JSON.parse"));
  });

  it("ERROR si verdict est une valeur inconnue", () => {
    const raw = `{"verdict":"MAYBE","findings":[],"next_action":""}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "ERROR");
  });

  it("findings = [] si absent", () => {
    const raw = `{"verdict":"PASS","next_action":"go"}`;
    const out = parseVerdictJSON(raw);
    assert.deepEqual(out.findings, []);
  });

  it("nextAction = '' si absent", () => {
    const raw = `{"verdict":"PASS","findings":[]}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.nextAction, "");
  });

  it("findings non-string sont stringifiés", () => {
    const raw = `{"verdict":"PASS","findings":[42, true, "ok"],"next_action":""}`;
    const out = parseVerdictJSON(raw);
    assert.deepEqual(out.findings, ["42", "true", "ok"]);
  });
});

describe("buildSessionSummary", () => {
  it("recommande APPROUVER si tous PASS", () => {
    const votes = [
      { agent: "claude" as const, verdict: "PASS" as const, findings: [], nextAction: "", durationMs: 100, rawOutput: "" },
      { agent: "codex" as const, verdict: "PASS" as const, findings: [], nextAction: "", durationMs: 110, rawOutput: "" },
    ];
    const s = buildSessionSummary(votes);
    assert.match(s, /APPROUVER ok/);
  });

  it("recommande REJETER si ≥1 BLOCK", () => {
    const votes = [
      { agent: "claude" as const, verdict: "PASS" as const, findings: [], nextAction: "", durationMs: 100, rawOutput: "" },
      { agent: "codex" as const, verdict: "BLOCK" as const, findings: ["bug"], nextAction: "rejeter", durationMs: 110, rawOutput: "" },
    ];
    const s = buildSessionSummary(votes);
    assert.match(s, /REJETER recommandé/);
  });

  it("recommande avec attention si ≥1 WARN sans BLOCK", () => {
    const votes = [
      { agent: "claude" as const, verdict: "WARN" as const, findings: ["style"], nextAction: "", durationMs: 100, rawOutput: "" },
      { agent: "codex" as const, verdict: "PASS" as const, findings: [], nextAction: "", durationMs: 110, rawOutput: "" },
    ];
    const s = buildSessionSummary(votes);
    assert.match(s, /attention/);
  });

  it("dit indispo si tous ERROR", () => {
    const votes = [
      { agent: "claude" as const, verdict: "ERROR" as const, findings: [], nextAction: "", durationMs: 100, rawOutput: "" },
      { agent: "codex" as const, verdict: "ERROR" as const, findings: [], nextAction: "", durationMs: 110, rawOutput: "" },
    ];
    const s = buildSessionSummary(votes);
    assert.match(s, /indispo/);
  });

  it("inclut le nombre de findings", () => {
    const votes = [
      { agent: "claude" as const, verdict: "WARN" as const, findings: ["a", "b"], nextAction: "", durationMs: 100, rawOutput: "" },
    ];
    const s = buildSessionSummary(votes);
    assert.match(s, /2 findings/);
  });
});

describe("formatCouncilForTelegram", () => {
  it("formate un session avec PASS+WARN sur 2 lignes par agent", () => {
    const session = {
      id: "s1",
      jobId: "j1",
      diffBytes: 100,
      startedAt: "2026-01-01T00:00:00Z",
      finishedAt: "2026-01-01T00:00:01Z",
      summary: "Council : claude=PASS, codex=WARN (1 findings). approuver avec attention.",
      votes: [
        { agent: "claude" as const, verdict: "PASS" as const, findings: [], nextAction: "merger", durationMs: 100, rawOutput: "" },
        { agent: "codex" as const, verdict: "WARN" as const, findings: ["edge case manquant"], nextAction: "ajouter test", durationMs: 120, rawOutput: "" },
      ],
    };
    const out = formatCouncilForTelegram(session);
    assert.match(out, /✅ CLAUDE — PASS/);
    assert.match(out, /⚠️ CODEX — WARN/);
    assert.match(out, /edge case manquant/);
    assert.match(out, /ajouter test/);
  });

  it("inclut les emojis selon verdict", () => {
    const session = {
      id: "s1", jobId: "j1", diffBytes: 0,
      startedAt: "", finishedAt: "", summary: "",
      votes: [
        { agent: "claude" as const, verdict: "BLOCK" as const, findings: ["sql inj"], nextAction: "fix", durationMs: 0, rawOutput: "" },
        { agent: "codex" as const, verdict: "ERROR" as const, findings: [], nextAction: "", durationMs: 0, rawOutput: "", error: "timeout" },
      ],
    };
    const out = formatCouncilForTelegram(session);
    assert.match(out, /🛑.*BLOCK/);
    assert.match(out, /❓.*ERROR/);
    assert.match(out, /timeout/);
  });

  it("tronque si trop gros", () => {
    // Findings très longs (proche du cap 200 chars/finding) pour dépasser
    // maxBytes même avec seulement 5 affichés.
    const longFindings = Array.from(
      { length: 100 },
      (_, i) => `finding ${i} ` + "x".repeat(190),
    );
    const session = {
      id: "s1", jobId: "j1", diffBytes: 0,
      startedAt: "", finishedAt: "", summary: "Council long",
      votes: [
        { agent: "claude" as const, verdict: "WARN" as const, findings: longFindings, nextAction: "next", durationMs: 0, rawOutput: "" },
      ],
    };
    const out = formatCouncilForTelegram(session, 500);
    assert.ok(out.length <= 500 + 20, `output too long: ${out.length}`);
    assert.match(out, /tronqué/);
  });
});
