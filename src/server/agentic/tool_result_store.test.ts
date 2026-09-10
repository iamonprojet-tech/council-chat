import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "boby-result-store-"));
process.env.BOBY_DB_PATH = join(scratch, "db.sqlite");
const { db } = await import("../db.ts");
const { createRun } = await import("./store.ts");
const { bindRunToolResults, RESULT_LIMIT_BYTES, RESULT_TTL_MS } = await import("./tool_result_store.ts");
const source = { tool_call_id: "call-1", tool_id: "filesystem.read_file", iteration: 1 };
function setup(now = Date.now) {
  const run = createRun({ user_id: "bibi", conversation_id: "same-conversation", goal: "read", model: "fixture" });
  return { run, access: bindRunToolResults(run.id, run.user_id, run.conversation_id, now) };
}
function clean() { db.exec("DELETE FROM agentic_tool_results"); }

test("recherche centrale, offsets, hash et reprise par une nouvelle capacité", () => {
  clean();
  const { run, access } = setup();
  const text = "avant ".repeat(4000) + "PREUVE CENTRALE: 47" + " après".repeat(4000);
  const ref = access.save(text, source)!;
  assert.equal(ref.char_size, text.length);
  assert.equal(ref.byte_size, Buffer.byteLength(text));
  assert.deepEqual(access.list().map((row) => ({ ...row })), [ref]);
  const restarted = bindRunToolResults(run.id, run.user_id, run.conversation_id);
  const read = restarted.read({ result_id: ref.result_id, query: "PREUVE", length: 50 });
  assert.equal(read.ok, true);
  assert.ok(read.data.start <= text.indexOf("PREUVE"));
  assert.equal(read.data.text, text.slice(read.data.start, read.data.end));
  assert.ok(read.data.text.includes("PREUVE CENTRALE: 47"));
  assert.equal(read.data.sha256, ref.sha256);
  const next = restarted.read({ result_id: ref.result_id, offset: read.data.next_offset });
  assert.equal(next.ok, true);
  assert.equal(access.list().length, 1, "relire ne crée pas d'archive récursive");
  const missing = access.read({ result_id: ref.result_id, query: "ABSENT" });
  assert.ok(missing.ok && !missing.data.found && missing.data.text === "");
  const end = access.read({ result_id: ref.result_id, offset: text.length });
  assert.ok(end.ok && end.data.next_offset === null && end.data.text === "");
});

test("références limitées au run, au propriétaire et à la conversation", () => {
  clean();
  const { run, access } = setup();
  const ref = access.save("donnée privée du run", source)!;
  assert.equal(setup().access.read({ result_id: ref.result_id }).ok, false);
  assert.throws(() => bindRunToolResults(run.id, "autre", run.conversation_id), /refusé/);
  assert.throws(() => bindRunToolResults(run.id, run.user_id, "autre"), /refusé/);
  assert.throws(() => bindRunToolResults("absent", "bibi", "c"), /refusé/);
  db.prepare("DELETE FROM agentic_runs WHERE id=?").run(run.id);
  assert.equal(access.read({ result_id: ref.result_id }).ok, false);
  assert.equal(access.save("après suppression", source), null);
});

test("expiration absolue conservée à la reprise et purge des contenus expirés", () => {
  clean();
  let instant = 1000;
  const { access } = setup(() => instant);
  const ref = access.save("avant expiration", source)!;
  instant += RESULT_TTL_MS - 1;
  assert.equal(access.read({ result_id: ref.result_id }).ok, true);
  instant++;
  assert.equal(access.read({ result_id: ref.result_id }).ok, false);
  assert.deepEqual(access.list(), []);
  access.save("nouveau", source);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM agentic_tool_results").get() as { n: number }).n, 1);
});

test("plafonds UTF-8 par résultat, par run et globaux sans troncature stockée", () => {
  clean();
  const { access } = setup();
  assert.equal(access.save("é".repeat(RESULT_LIMIT_BYTES), source), null);
  const text = "x".repeat(RESULT_LIMIT_BYTES);
  for (let i = 0; i < 4; i++) assert.ok(access.save(text, source));
  assert.equal(access.save("un octet de trop", source), null);
  for (let r = 0; r < 15; r++) {
    const another = setup().access;
    for (let i = 0; i < 4; i++) assert.ok(another.save(text, source));
  }
  assert.equal(setup().access.save("quota global atteint", source), null);
  clean();
});

test("arguments invalides, métadonnées bornées, positions et recherche littérale", () => {
  const { access } = setup();
  assert.equal(access.save("", source), null);
  assert.equal(access.save("x", { ...source, iteration: 0 }), null);
  assert.equal(access.save("x", { ...source, iteration: NaN }), null);
  assert.equal(access.save("x", { ...source, tool_id: "x".repeat(201) }), null);
  assert.equal(access.save("x", { ...source, tool_call_id: "x".repeat(201) }), null);
  const ref = access.save("a🚀b[c].*fin", source)!;
  for (const args of [{ result_id: undefined }, { result_id: "../autre" }, { offset: -1 }, { offset: 0.1 },
    { offset: "0" }, { length: 1 }, { length: 1001 }, { query: 2 },
    { query: "x".repeat(161) }, { owner: "autre" }, { query: "trop long", length: 2 }]) {
    assert.equal(access.read({ result_id: ref.result_id, ...args }).ok, false, JSON.stringify(args));
  }
  assert.equal(access.read({ result_id: ref.result_id, offset: 100 }).ok, false);
  const pair = access.read({ result_id: ref.result_id, offset: 2, length: 2 });
  assert.ok(pair.ok && pair.data.start === 1 && pair.data.text === "🚀");
  const boundary = access.read({ result_id: ref.result_id, offset: 0, length: 2 });
  assert.ok(boundary.ok && boundary.data.text === "a" && boundary.data.next_offset === 1);
  const literal = access.read({ result_id: ref.result_id, query: "[c].*" });
  assert.ok(literal.ok && literal.data.text.includes("[c].*fin"));
});

test("un contenu, une taille ou une empreinte altérés sont refusés", () => {
  clean();
  const { access } = setup();
  for (const field of ["content", "sha256", "char_size", "byte_size"]) {
    const ref = access.save("contenu original", source)!;
    // Identifiants statiques de test, jamais des arguments produit.
    const statements = {
      content: "UPDATE agentic_tool_results SET content='autre' WHERE result_id=?",
      sha256: "UPDATE agentic_tool_results SET sha256='altéré' WHERE result_id=?",
      char_size: "UPDATE agentic_tool_results SET char_size=1 WHERE result_id=?",
      byte_size: "UPDATE agentic_tool_results SET byte_size=1 WHERE result_id=?",
    };
    db.prepare(statements[field as keyof typeof statements]).run(ref.result_id);
    const result = access.read({ result_id: ref.result_id });
    assert.ok(!result.ok && result.error.includes("Intégrité"));
  }
});


test("une recherche Unicode mal formée ne peut produire une fausse correspondance", () => {
  const { access } = setup();
  for (const [content, query] of [["🚀A", "\uDE80A"], ["A🚀B", "A\uD83D"]]) {
    const ref = access.save(content!, source)!;
    const read = access.read({ result_id: ref.result_id, query, length: 2 });
    assert.equal(read.ok, false, JSON.stringify({ content, query, read }));
  }
});


test("la recherche conserve le contexte précédent sans perdre la correspondance sous un petit plafond", () => {
  const { access } = setup();
  const text = "préambule ".repeat(40) + "Il est faux que B17 a échoué. Le contrôle est valide." + " suite".repeat(50);
  const ref = access.save(text, source)!;
  const contextual = access.read({ result_id: ref.result_id, query: "B17", length: 120 });
  assert.ok(contextual.ok && contextual.data.text.includes("Il est faux que B17 a échoué."));
  for (const length of [3, 4, 5, 6, 12, 120]) {
    const passage = access.read({ result_id: ref.result_id, query: "B17", length });
    assert.ok(passage.ok && passage.data.found && passage.data.text.includes("B17"));
    assert.ok(passage.ok && passage.data.text.length <= length);
  }
});
