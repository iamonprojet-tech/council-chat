import { strict as assert } from "node:assert";
import { test } from "node:test";
import { badgeText, freshItems, parseDay } from "./inbox.ts";

test("parseDay lit le total et les demandes de /api/day", () => {
  const day = { ok: true, to_validate: { total: 25, items: [{ id: "question:a", title: "A" }, { id: 3 }, null, { id: "workflow:b", title: "B" }] } };
  assert.deepEqual(parseDay(day), { total: 25, items: [{ id: "question:a", title: "A" }, { id: "workflow:b", title: "B" }] });
});

test("parseDay refuse une réponse inexploitable", () => {
  for (const d of [null, "x", { ok: false, to_validate: { total: 1 } }, { ok: true }, { ok: true, to_validate: { total: -1 } }, { ok: true, to_validate: { total: 1.5 } }]) {
    assert.equal(parseDay(d), null);
  }
  assert.deepEqual(parseDay({ ok: true, to_validate: { total: 0 } }), { total: 0, items: [] });
});

test("freshItems : rien de nouveau à la première lecture, puis seulement l'inédit", () => {
  const items = [{ id: "a", title: "A" }, { id: "b", title: "B" }];
  assert.deepEqual(freshItems(null, items), []);
  assert.deepEqual(freshItems(new Set(["a"]), items), [{ id: "b", title: "B" }]);
});

test("badge du Dock", () => {
  assert.equal(badgeText(0), "");
  assert.equal(badgeText(7), "7");
  assert.equal(badgeText(120), "99+");
});
