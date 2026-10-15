import { strict as assert } from "node:assert";
import { test } from "node:test";

import { dismissToast, placeOf, toast, toastStore, visibleToasts } from "./toasts.ts";

test("toasts : l'info et la réussite en bas à droite, l'erreur et l'action en haut au centre", () => {
  assert.equal(placeOf("info"), "bottom-right");
  assert.equal(placeOf("success"), "bottom-right");
  assert.equal(placeOf("error"), "top-center");
  assert.equal(placeOf("action"), "top-center");
});

test("toasts : trois visibles par place, le reste compté ; une erreur reste jusqu'à ce qu'on la ferme", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  toastStore.setState({ toasts: [] });
  for (let i = 0; i < 5; i += 1) toast({ tone: "success", text: `fait ${i}` });
  const err = toast({ tone: "error", text: "Codex ne répond pas." });
  const { shown, more } = visibleToasts(toastStore.getState().toasts, "bottom-right");
  assert.deepEqual(shown.map((x) => x.text), ["fait 2", "fait 3", "fait 4"]);
  assert.equal(more, 2);
  t.mock.timers.tick(4000);
  assert.deepEqual(toastStore.getState().toasts.map((x) => x.id), [err], "les réussites partent après 4 s, pas l'erreur");
  dismissToast(err);
  assert.equal(toastStore.getState().toasts.length, 0);
});
