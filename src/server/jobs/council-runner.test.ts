// Tests pour council-runner.ts.
//
// Tests UNITAIRES (pas de vrai spawn claude/codex — trop lent + creds
// + coût) :
//   - parseVerdictJSON : robustesse au markdown autour, JSON malformé,
//     champs manquants, verdicts invalides.
//   - buildSessionSummary : agrégation des votes en 1 ligne lisible.
//   - formatCouncilForTelegram : formatage final pour Telegram.

import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-council-runner-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const {
  CouncilAlreadyInFlightError,
  buildSessionSummary,
  formatCouncilForTelegram,
  parseVerdictJSON,
  runCouncilOnDiff,
} = await import("./council-runner.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

describe("parseVerdictJSON — fix P2.5 robustesse parser", () => {
  it("parse un JSON propre PASS", () => {
    const raw = `{"verdict":"PASS","findings":[],"next_action":"merger"}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "PASS");
    assert.deepEqual(out.findings, []);
    assert.equal(out.nextAction, "merger");
  });

  it("normalise les verdicts lowercase (Pass, pass, PASS)", () => {
    for (const v of ["pass", "Pass", "PASS", " pass "]) {
      const out = parseVerdictJSON(`{"verdict":"${v}","findings":[],"next_action":""}`);
      assert.equal(out.verdict, "PASS", `failed for verdict="${v}"`);
    }
    for (const v of ["warn", "Warn", "WARN"]) {
      const out = parseVerdictJSON(`{"verdict":"${v}","findings":[],"next_action":""}`);
      assert.equal(out.verdict, "WARN");
    }
    for (const v of ["block", "Block", "BLOCK"]) {
      const out = parseVerdictJSON(`{"verdict":"${v}","findings":[],"next_action":""}`);
      assert.equal(out.verdict, "BLOCK");
    }
  });

  it("stringify les findings nested objects (avant : '[object Object]')", () => {
    const raw = `{"verdict":"WARN","findings":[{"file":"foo.ts","msg":"bug"},["a","b"]],"next_action":""}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.findings.length, 2);
    assert.match(out.findings[0]!, /foo\.ts/);
    assert.match(out.findings[0]!, /bug/);
    assert.match(out.findings[1]!, /a/);
  });

  it("extrait JSON balanced quand prose contient accolades", () => {
    // Le greedy regex précédent prenait { au 1er { et } au dernier },
    // donc cassait avec ce cas (l'objet ne contient PAS le "}foo{").
    const raw = `Analyse : { meaningless prose } puis voici le verdict :\n{"verdict":"PASS","findings":["ok"],"next_action":"go"}\nFin.`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "PASS");
    assert.deepEqual(out.findings, ["ok"]);
  });

  it("respecte les accolades dans les strings du JSON", () => {
    // Si findings contient une string avec "}", le parser balanced doit
    // continuer (les strings sont skip).
    const raw = `{"verdict":"WARN","findings":["fonction {a, b} mal typée"],"next_action":""}`;
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "WARN");
    assert.match(out.findings[0]!, /mal typée/);
  });

  it("extrait du fenced markdown ```json ... ```", () => {
    const raw = "```json\n{\"verdict\":\"BLOCK\",\"findings\":[\"x\"],\"next_action\":\"\"}\n```";
    const out = parseVerdictJSON(raw);
    assert.equal(out.verdict, "BLOCK");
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

describe("runCouncilOnDiff — fix P1.2 lock concurrent", () => {
  it("CouncilAlreadyInFlightError si une session non-finie existe déjà pour le job", async () => {
    const jobId = `test-job-${Math.random()}`;
    // Insère manuellement une session in-flight (pas de finished_at).
    db.prepare(
      "INSERT INTO council_sessions (id, job_id, diff_bytes, created_at) VALUES (?, ?, 0, ?)",
    ).run(`s-${Math.random()}`, jobId, new Date().toISOString());

    // Maintenant runCouncilOnDiff doit throw avant de spawner quoi
    // que ce soit. On force un binaire claude qui prendrait beaucoup
    // de temps SI on l'appelait — si ce test passe rapidement, c'est
    // bien que le lock a fait court-circuit.
    process.env.BOBY_CLAUDE_BIN = "/bin/true";
    process.env.BOBY_CODEX_BIN = "/bin/true";

    await assert.rejects(
      () => runCouncilOnDiff(jobId, "fake diff"),
      (err: unknown) => err instanceof CouncilAlreadyInFlightError,
    );
  });

  it("autorise une 2e session pour le même job si la 1ère est finie", async () => {
    const jobId = `test-job-finished-${Math.random()}`;
    // Session précédente déjà finie
    db.prepare(
      "INSERT INTO council_sessions (id, job_id, diff_bytes, created_at, finished_at) VALUES (?, ?, 0, ?, ?)",
    ).run(`s-${Math.random()}`, jobId, "2026-01-01T00:00:00Z", "2026-01-01T00:01:00Z");

    process.env.BOBY_CLAUDE_BIN = "/bin/echo";
    process.env.BOBY_CODEX_BIN = "/bin/echo";
    // /bin/echo renvoie code 0 mais stdout ne contient pas de JSON →
    // les votes seront ERROR mais la session sera créée et persistée.
    const result = await runCouncilOnDiff(jobId, "x");
    assert.ok(result.id);
    assert.equal(result.jobId, jobId);
    assert.equal(result.votes.length, 2);
    assert.ok(result.votes.every((v) => v.verdict === "ERROR"));
  });
});

describe("runCouncilOnDiff — arrêt de la mission", () => {
  it("l'abort tue le CLI de revue en cours et termine la session sans attendre le délai", async () => {
    const bin = join(TMP, "revue-lente.sh");
    // Ignore SIGTERM et laisse un descendant : seul un kill du groupe les arrête.
    const pidFile = join(TMP, "descendant.pid");
    writeFileSync(bin, `#!/bin/sh\ntrap '' TERM\nsleep 30 &\necho $! > ${pidFile}\nwait\n`);
    chmodSync(bin, 0o755);
    process.env.BOBY_CODEX_BIN = bin;
    const controller = new AbortController();
    const started = Date.now();
    // Arrêt une fois le descendant lancé et son pid écrit (un délai fixe échoue sur une machine chargée).
    const armed = setInterval(() => {
      let pid = "";
      try { pid = readFileSync(pidFile, "utf8").trim(); } catch { /* pas encore écrit */ }
      if (pid) { clearInterval(armed); controller.abort(); }
    }, 10);
    const session = await runCouncilOnDiff(`test-job-abort-${Math.random()}`, "x", ["codex"], controller.signal);
    clearInterval(armed);
    assert.ok(Date.now() - started < 5000, "pas d'attente du délai de 180 s");
    assert.equal(session.votes[0]!.verdict, "ERROR");
    assert.equal(session.votes[0]!.error, "arrêt demandé");
    assert.ok(session.finishedAt);
    const descendant = Number(readFileSync(pidFile, "utf8"));
    // Le noyau met quelques millisecondes à retirer un processus tué : on attend au plus 1 s
    // (l'assertion immédiate échouait par intermittence en CI).
    for (let i = 0; i < 100; i++) {
      try { process.kill(descendant, 0); } catch { break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.throws(() => process.kill(descendant, 0), /ESRCH/, "aucun descendant du CLI de revue en vie");
    // Via la revue d'un patch : trace « interrompue », jamais « terminée ».
    const { reviewPatchWithCouncil } = await import("../projects/review.ts");
    const patch = { id: `patch-abort-${Math.random()}`, diff_text: "x" } as Parameters<typeof reviewPatchWithCouncil>[0]["patch"];
    await reviewPatchWithCouncil({ patch, projectId: "p", agents: ["codex"], signal: controller.signal });
    const kinds = (db.prepare(
      "SELECT kind FROM audit_events WHERE json_extract(payload_json,'$.patchId')=?",
    ).all(patch.id) as { kind: string }[]).map((r) => r.kind);
    assert.deepEqual(kinds, ["patch.review.interrupted"]);
    // Déjà arrêtée : aucun CLI lancé.
    const again = await runCouncilOnDiff(`test-job-abort-${Math.random()}`, "x", ["codex"], controller.signal);
    assert.equal(again.votes[0]!.error, "arrêt demandé");
  });

  it("revue arrêtée après un premier PASS : aucun verdict exploitable pour l'application du patch (constat Codex P2)", async () => {
    const pass = join(TMP, "revue-pass.sh");
    const passDone = join(TMP, "revue-pass.done");
    writeFileSync(pass, `#!/bin/sh\necho '{"verdict":"PASS","findings":[],"next_action":"ok"}'\n: > ${passDone}\n`);
    chmodSync(pass, 0o755);
    const slow = join(TMP, "revue-lente-2.sh");
    const pidFile = join(TMP, "lente-2.pid");
    writeFileSync(slow, `#!/bin/sh\nsleep 30 &\necho $! > ${pidFile}\nwait\n`);
    chmodSync(slow, 0o755);
    process.env.BOBY_CLAUDE_BIN = pass;
    process.env.BOBY_CODEX_BIN = slow;
    const controller = new AbortController();
    const armed = setInterval(() => {
      let pid = "";
      try { pid = readFileSync(pidFile, "utf8").trim(); } catch { /* pas encore écrit */ }
      // N'arrêter qu'une fois le PASS de l'autre relecteur rendu ET son processus refermé :
      // sous charge, l'arrêt partait avant et le PASS attendu devenait ERROR (échec intermittent).
      if (pid && existsSync(passDone)) { clearInterval(armed); setTimeout(() => controller.abort(), 300); }
    }, 10);
    const { reviewPatchWithCouncil } = await import("../projects/review.ts");
    const { getLatestCouncilVerdict } = await import("../db.ts");
    const patch = { id: `patch-partiel-${Math.random()}`, diff_text: "x" } as Parameters<typeof reviewPatchWithCouncil>[0]["patch"];
    const { session } = await reviewPatchWithCouncil({ patch, projectId: "p", agents: ["claude", "codex"], signal: controller.signal });
    clearInterval(armed);
    assert.deepEqual(session.votes.map((v) => v.verdict), ["PASS", "ERROR"]);
    assert.equal(getLatestCouncilVerdict(patch.id), null, "la revue interrompue ne vaut pas PASS");
  });

  it("un CLI déjà en timeout qui ignore SIGTERM est tué, groupe compris, par l'arrêt qui suit (constat Codex P2)", async () => {
    const bin = join(TMP, "revue-sourde.sh");
    const pidFile = join(TMP, "sourd.pid");
    writeFileSync(bin, `#!/bin/sh\ntrap '' TERM\nsleep 30 &\necho "$$ $!" > ${pidFile}\nwait\n`);
    chmodSync(bin, 0o755);
    process.env.BOBY_CODEX_BIN = bin;
    process.env.BOBY_COUNCIL_TIMEOUT_MS = "300";
    const controller = new AbortController();
    try {
      const session = await runCouncilOnDiff(`test-job-timeout-${Math.random()}`, "x", ["codex"], controller.signal);
      assert.match(session.votes[0]!.error ?? "", /timeout/);
    } finally {
      delete process.env.BOBY_COUNCIL_TIMEOUT_MS;
    }
    const pids = readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
    assert.doesNotThrow(() => process.kill(pids[0]!, 0), "le CLI sourd survit au SIGTERM du timeout");
    controller.abort();
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(pids.filter(alive), [], "CLI et descendant tués");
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
