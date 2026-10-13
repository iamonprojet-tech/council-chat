// Spec 009 — injection : gate OFF ⇒ prompt inchangé ; caps 5 / 12 000 / 32 000 ;
// statuts exclus ; `$` inconnu ignoré + audit ; télémétrie.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { listAuditEvents, setSetting } from "../db.ts";
import { SKILLS_SETTING_KEYS } from "./config.ts";
import {
  ALWAYS_MAX_CHARS,
  ALWAYS_MAX_SKILLS,
  SKILLS_PREAMBLE,
  TOTAL_MAX_CHARS,
  buildSkillsBlock,
  withSkillsPrefix,
} from "./inject.ts";
import { runWithSkillInvocations } from "./invoke.ts";
import { activateSkill, archiveSkill, getSkill, pinSkill, upsertSkill } from "./store.ts";
import { validateSkill } from "./validate.ts";

const NOW = new Date("2026-10-13T12:00:00.000Z");
const CONV = { conversationId: "conv-inject", now: NOW };

function seed(name: string, opts: { body?: string; always?: boolean; invocable?: boolean; activate?: boolean; usedAt?: Date } = {}): void {
  const fm = [`name: ${name}`, `description: d ${name}`];
  if (opts.always) fm.push("alwaysApply: true");
  if (opts.invocable === false) fm.push("userInvocable: false");
  const r = validateSkill(`---\n${fm.join("\n")}\n---\n${opts.body ?? `corps de ${name}`}\n`, {});
  if (!r.ok) throw new Error(r.reason);
  upsertSkill(r.skill, { createdBy: "user" }, { now: NOW });
  if (opts.activate !== false) activateSkill(name, { now: NOW });
}

function enabled(on: boolean): void {
  setSetting(SKILLS_SETTING_KEYS.enabled, on ? "true" : "false");
}

test("gate skills.enabled OFF (défaut) ⇒ system prompt octet pour octet inchangé, aucune télémétrie", async () => {
  seed("off-a", { always: true });
  const consigne = "Consigne étrange \n\n avec espaces ";
  await runWithSkillInvocations("fais $off-a", async () => {
    assert.equal(withSkillsPrefix(consigne, CONV), consigne);
    assert.equal(withSkillsPrefix("", CONV), "");
  });
  assert.equal(getSkill("off-a")?.inject_count, 0);
  archiveSkill("off-a", "fin du test", { now: NOW });
});

test("gate ON : bloc <skills> en tête, préambule, alwaysApply active uniquement, puis la consigne", async () => {
  enabled(true);
  try {
    seed("on-always", { always: true });
    seed("on-draft", { always: true, activate: false });
    seed("on-archived", { always: true });
    archiveSkill("on-archived", null, { now: NOW });
    seed("on-manual");
    const out = await runWithSkillInvocations("sans jeton", async () => withSkillsPrefix("CONSIGNE", CONV));
    assert.ok(out.startsWith('<skills source="boby" always="1" invoked="0" budget_chars="32000">'), out.slice(0, 80));
    assert.ok(out.includes(SKILLS_PREAMBLE));
    assert.ok(out.includes("[skill:on-always v1 trigger:always src:user]\ncorps de on-always"));
    assert.ok(!out.includes("on-draft"));
    assert.ok(!out.includes("on-archived"));
    assert.ok(!out.includes("on-manual"), "une skill sans alwaysApply ni $ n'est pas injectée");
    assert.ok(out.endsWith("</skills>\n\n---\n\nCONSIGNE"));
    assert.equal(getSkill("on-always")?.inject_count, 1);
    assert.equal(getSkill("on-always")?.last_used_at, NOW.toISOString());
    // Sans consigne : le bloc seul.
    const bare = await runWithSkillInvocations("", async () => withSkillsPrefix("", CONV));
    assert.ok(bare.endsWith("</skills>"));
  } finally {
    enabled(false);
    archiveSkill("on-always", "fin du test", { now: NOW });
  }
});

test("`$nom` : active ou stale et userInvocable ; inconnu / draft / non invocable ⇒ ignoré + audit, une seule fois par tour", async () => {
  enabled(true);
  try {
    seed("inv-ok");
    seed("inv-draft", { activate: false });
    seed("inv-hidden", { invocable: false });
    const before = listAuditEvents(500).filter((e) => e.kind === "skill.invoke_refused").length;
    await runWithSkillInvocations("$inv-ok $inv-draft $nope", async () => {
      const a = withSkillsPrefix("C", CONV);
      assert.ok(a.includes('invoked="1"'));
      assert.ok(a.includes("[skill:inv-ok v1 trigger:manual src:user]\ncorps de inv-ok"));
      assert.ok(!a.includes("inv-draft"));
      // Fan-out : second connecteur du même tour ⇒ même bloc, pas de double décompte.
      withSkillsPrefix("C", CONV);
    });
    assert.equal(getSkill("inv-ok")?.invoke_count, 1);
    assert.equal(getSkill("inv-ok")?.inject_count, 2, "inject_count compte chaque connecteur");
    const refused = listAuditEvents(500).filter((e) => e.kind === "skill.invoke_refused");
    assert.equal(refused.length - before, 2);
    const reasons = refused.slice(0, 2).map((e) => (e.payload as { name: string; reason: string }).reason).sort();
    assert.deepEqual(reasons, ["status", "unknown"]);
    assert.equal(listAuditEvents(500).filter((e) => e.kind === "skill.invoked" && (e.payload as { name: string }).name === "inv-ok").length, 1);

    const hidden = buildSkillsBlock(["inv-hidden"]);
    assert.deepEqual(hidden.refused, [{ name: "inv-hidden", reason: "not_invocable" }]);
  } finally {
    enabled(false);
  }
});

test("caps alwaysApply : au plus 5 skills et 12 000 caractères, épinglées d'abord puis last_used_at desc", () => {
  for (let i = 0; i < 7; i++) seed(`cap-${i}`, { always: true });
  pinSkill("cap-6", true, { now: NOW });
  // cap-3 utilisée récemment ⇒ devant les autres non épinglées.
  upsertSkill(validateSkill("---\nname: cap-3\ndescription: d\nalwaysApply: true\n---\ncorps de cap-3 bis\n", {}).ok
    ? (validateSkill("---\nname: cap-3\ndescription: d\nalwaysApply: true\n---\ncorps de cap-3 bis\n", {}) as { ok: true; skill: never }).skill
    : (undefined as never), { createdBy: "user" }, { now: NOW });
  const block = buildSkillsBlock([]);
  assert.equal(block.always.length, ALWAYS_MAX_SKILLS);
  assert.equal(block.always[0]!.name, "cap-6", "épinglée en tête");
  assert.equal(block.dropped.length, 2);

  // Corps volumineux : la cap de 12 000 caractères écarte ce qui ne tient pas.
  seed("big-1", { always: true, body: "x".repeat(7_000) });
  seed("big-2", { always: true, body: "y".repeat(7_000) });
  pinSkill("big-1", true, { now: NOW });
  pinSkill("big-2", true, { now: NOW });
  const big = buildSkillsBlock([]);
  const chars = big.always.reduce((n, s) => n + s.body.length, 0);
  assert.ok(chars <= ALWAYS_MAX_CHARS, `${chars} > ${ALWAYS_MAX_CHARS}`);
  assert.ok(big.always.some((s) => s.name === "big-1"));
  assert.ok(big.dropped.includes("big-2"));
});

test("budget total 32 000 : coupe les alwaysApply non épinglées d'abord, puis refuse le `$` qui ne tient pas (motif budget)", () => {
  // Nettoyage : archive les alwaysApply des tests précédents.
  for (const n of ["cap-0", "cap-1", "cap-2", "cap-3", "cap-4", "cap-5", "cap-6", "big-1", "big-2"]) {
    pinSkill(n, false, { now: NOW });
    archiveSkill(n, "test", { now: NOW });
  }
  seed("bud-always", { always: true, body: "a".repeat(10_000) });
  seed("bud-pinned", { always: true, body: "p".repeat(1_000) });
  pinSkill("bud-pinned", true, { now: NOW });
  seed("bud-m1", { body: "m".repeat(15_900) });
  seed("bud-m2", { body: "n".repeat(15_900) });

  const block = buildSkillsBlock(["bud-m1", "bud-m2"]);
  assert.ok(block.text.length <= TOTAL_MAX_CHARS, String(block.text.length));
  assert.deepEqual(block.always.map((s) => s.name), ["bud-pinned"], "l'alwaysApply non épinglée est coupée, l'épinglée reste");
  assert.deepEqual(block.dropped, ["bud-always"]);
  assert.deepEqual(block.invoked.map((s) => s.name), ["bud-m1"]);
  assert.deepEqual(block.refused, [{ name: "bud-m2", reason: "budget" }]);
  assert.ok(block.text.includes("m".repeat(15_900)), "un $ accepté est injecté en entier, jamais tronqué");
});

test("une injection qui échoue ne casse pas le tour : la consigne revient inchangée", async () => {
  enabled(true);
  try {
    const out = await runWithSkillInvocations("x", async () => withSkillsPrefix("C", { conversationId: "c", now: new Date("invalid") }));
    assert.equal(out, "C");
  } finally {
    enabled(false);
  }
});

test("`$nom` sur une alwaysApply : l'invocation explicite est conservée (manual, comptée, refusée explicitement si le budget manque)", async () => {
  // Nettoyage : plus aucune alwaysApply active des tests précédents.
  for (const n of ["bud-always", "bud-pinned"]) {
    pinSkill(n, false, { now: NOW });
    archiveSkill(n, "test", { now: NOW });
  }
  seed("dd-always", { always: true, body: "a".repeat(10_000) });
  seed("dd-m1", { body: "m".repeat(12_000) });
  seed("dd-m2", { body: "n".repeat(12_000) });

  // Sans pression de budget : une seule entrée, traitée comme un `$` (trigger manual).
  const small = buildSkillsBlock(["dd-always"]);
  assert.deepEqual(small.always.map((s) => s.name), []);
  assert.deepEqual(small.invoked.map((s) => s.name), ["dd-always"]);
  assert.equal((small.text.match(/\[skill:dd-always /g) ?? []).length, 1, "jamais injectée deux fois");
  assert.ok(small.text.includes("[skill:dd-always v1 trigger:manual src:user]"));

  // Sous pression : la skill demandée explicitement n'est jamais évincée en silence
  // comme simple always non épinglée ; c'est le dernier `$` qui est refusé (motif budget).
  const block = buildSkillsBlock(["dd-always", "dd-m1", "dd-m2"]);
  assert.ok(block.text.length <= TOTAL_MAX_CHARS, String(block.text.length));
  assert.deepEqual(block.invoked.map((s) => s.name), ["dd-always", "dd-m1"]);
  assert.deepEqual(block.dropped, []);
  assert.deepEqual(block.refused, [{ name: "dd-m2", reason: "budget" }]);
  assert.ok(block.text.includes("[skill:dd-always v1 trigger:manual src:user]\n" + "a".repeat(10_000)));

  // Télémétrie : l'invocation explicite d'une alwaysApply compte comme un `$`.
  enabled(true);
  try {
    await runWithSkillInvocations("$dd-always", async () => { withSkillsPrefix("C", CONV); });
    assert.equal(getSkill("dd-always")?.invoke_count, 1);
    assert.ok(listAuditEvents(50).some((e) => e.kind === "skill.invoked" && (e.payload as { name: string }).name === "dd-always"));
  } finally {
    enabled(false);
    archiveSkill("dd-always", "fin du test", { now: NOW });
  }
});
