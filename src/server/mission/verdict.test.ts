import assert from "node:assert/strict";
import { test } from "node:test";
import { applyVerdict, extractJson, parsePlan, parseVerdict, weakCriteria } from "./verdict.ts";

test("extractJson : bloc ```json, texte autour, accolades dans les chaînes, rien d'exploitable", () => {
  assert.deepEqual(extractJson("Voici :\n```json\n{\"a\":1}\n```\nvoilà"), { a: 1 });
  assert.deepEqual(extractJson("Bien sûr ! {\"a\":\"x } y\"} merci"), { a: "x } y" });
  assert.deepEqual(extractJson("{ pas du json } puis {\"b\":2}"), { b: 2 });
  assert.equal(extractJson("rien ici"), null);
  assert.equal(extractJson("[1,2]"), null);
});

test("parsePlan : plan complet, plan sans titre, plan inexploitable", () => {
  const p = parsePlan('```json\n{"goal":"Un site","title":"Salon","choices":["sobre"],"criteria":["a","b","c","d"],"question":"Quel nom ?","defaut":"Salon Léa"}\n```');
  assert.equal(p?.title, "Salon");
  assert.equal(p?.question, "Quel nom ?");
  assert.equal(parsePlan('{"goal":"x","criteria":["a"]}')?.title, "");
  assert.equal(parsePlan('{"goal":"x"}'), null);
  assert.equal(parsePlan("je ne sais pas"), null);
});

test("weakCriteria : moins de 4, critère de goût, liste correcte", () => {
  assert.match(weakCriteria(["a", "b"])!, /entre 4 et 8/);
  assert.match(weakCriteria(["a", "b", "c", "Un design moderne"])!, /goût/);
  assert.match(weakCriteria(["a", "b", "c", "Le site est beau"])!, /goût/);
  assert.match(weakCriteria(["a", "b", "c", "Un design élégant"])!, /goût/, "D10 : mot accentué en début");
  assert.match(weakCriteria(["a", "b", "c", "Un texte soigné"])!, /goût/, "D10 : mot accentué en fin");
  assert.equal(weakCriteria(["a", "b", "c", "Chaque produit a sa propre page"]), null, "« propre » n'est plus flou");
  assert.equal(weakCriteria(["La page a un bouton « Envoyer »", "b", "c", "d"]), null);
});

test("parseVerdict et applyVerdict : id « 1 » ou « c1 », critère non jugé = non_teste", () => {
  const v = parseVerdict('{"criteria":[{"id":"c1","status":"tenu"},{"id":2,"status":"non_tenu","note":"pas de bouton"},{"id":"c3","status":"peut-être"}],"problems":["x"]}')!;
  assert.deepEqual(v.problems, ["x"]);
  const plan = [1, 2, 3].map((n) => ({ id: `c${n}`, text: `t${n}`, status: "non_teste" as const }));
  const out = applyVerdict(plan, v, "pas vu");
  assert.deepEqual(out.map((c) => c.status), ["tenu", "non_tenu", "non_teste"]);
  assert.equal(out[1]!.note, "pas de bouton");
  assert.equal(out[2]!.note, "pas vu");
  assert.equal(parseVerdict("{\"criteria\":[]}"), null);
  assert.equal(parseVerdict("tout est bon"), null);
});

test("D4 : « non_verifiable » est lu, puis devient non_teste avec la note du relecteur", () => {
  const v = parseVerdict('{"criteria":[{"id":"c1","status":"non_verifiable","note":"image"},{"id":"c2","status":"non_verifiable"}]}')!;
  const out = applyVerdict([1, 2].map((n) => ({ id: `c${n}`, text: `t${n}`, status: "non_teste" as const })), v, "pas vu");
  assert.deepEqual(out.map((c) => [c.status, c.note]), [["non_teste", "image"], ["non_teste", "pas vu"]]);
});

test("R11 : des milliers d'accolades non fermées ne rendent pas la lecture quadratique", () => {
  const t0 = performance.now();
  assert.equal(extractJson("{".repeat(200_000)), null);
  assert.deepEqual(extractJson(`${"{".repeat(30)} {"criteria":[]}`), { criteria: [] });
  assert.ok(performance.now() - t0 < 5_000);
});

test("une réponse « ```json » jamais fermée, suivie d'espaces, se lit sans figer Boby", () => {
  const t0 = performance.now();
  assert.equal(extractJson("```json" + " ".repeat(200_000)), null);
  assert.ok(performance.now() - t0 < 500, `trop lent : ${Math.round(performance.now() - t0)} ms`);
  assert.deepEqual(extractJson("Voici :\n```json\n{\"a\": 1}\n```\nfin"), { a: 1 });
  assert.deepEqual(extractJson("```\n{\"b\": 2}\n```"), { b: 2 });
});
