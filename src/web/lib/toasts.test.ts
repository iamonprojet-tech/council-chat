import { strict as assert } from "node:assert";
import { test } from "node:test";

import { dismissToast, pauseToast, placeOf, resumeToast, runToastAction, toast, toastStore, visibleToasts } from "./toasts.ts";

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

test("toasts : l'expiration s'arrête pendant l'interaction et reprend pour le temps restant", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  toastStore.setState({ toasts: [] });
  const id = toast({ tone: "success", text: "Relance envoyée.", action: { label: "Annuler", run: () => {} } });
  t.mock.timers.tick(3000);
  pauseToast(id, "survol");
  t.mock.timers.tick(10_000);
  assert.equal(toastStore.getState().toasts.length, 1, "en pause : le toast reste");
  resumeToast(id, "survol");
  t.mock.timers.tick(999);
  assert.equal(toastStore.getState().toasts.length, 1, "il reste 1 s, pas 4");
  t.mock.timers.tick(1);
  assert.equal(toastStore.getState().toasts.length, 0);
});

test("toasts : une action asynchrone est attendue ; un échec devient une erreur", async () => {
  toastStore.setState({ toasts: [] });
  let finish!: () => void;
  const ok = toast({ tone: "success", text: "Archivée.", action: { label: "Annuler", run: () => new Promise<void>((r) => { finish = r; }) } });
  const running = runToastAction(toastStore.getState().toasts[0]);
  assert.deepEqual(toastStore.getState().toasts.map((x) => x.id), [ok], "le toast reste pendant l'action");
  finish();
  await running;
  assert.equal(toastStore.getState().toasts.length, 0);

  toast({ tone: "success", text: "Archivée.", action: { label: "Annuler", run: async () => { throw new Error("Annulation impossible : le message est parti."); } } });
  await runToastAction(toastStore.getState().toasts[0]);
  assert.deepEqual(toastStore.getState().toasts.map((x) => [x.tone, x.text]), [["error", "Annulation impossible : le message est parti."]]);
  dismissToast(toastStore.getState().toasts[0].id);
});

test("toasts : le délai ne reprend que lorsqu'aucune pause ne reste (survol, focus, onglet caché)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  toastStore.setState({ toasts: [] });
  const id = toast({ tone: "success", text: "Relance envoyée." });
  pauseToast(id, "survol");
  pauseToast(id, "focus");
  resumeToast(id, "survol");
  t.mock.timers.tick(10_000);
  assert.equal(toastStore.getState().toasts.length, 1, "le focus est encore dedans");
  resumeToast(id, "focus");
  t.mock.timers.tick(4000);
  assert.equal(toastStore.getState().toasts.length, 0);

  const g = globalThis as { document?: unknown };
  g.document = { hidden: true };
  try {
    const cache = toast({ tone: "success", text: "Fini pendant votre absence." });
    t.mock.timers.tick(10_000);
    assert.equal(toastStore.getState().toasts.length, 1, "créé dans un onglet caché : il attend d'être vu");
    resumeToast(cache, "cache");
    t.mock.timers.tick(4000);
    assert.equal(toastStore.getState().toasts.length, 0);
  } finally {
    delete g.document;
  }
});

test("toasts : une action en cours ne se relance pas au second clic", async () => {
  toastStore.setState({ toasts: [] });
  let runs = 0;
  let finish!: () => void;
  toast({ tone: "success", text: "Archivée.", action: { label: "Annuler", run: () => { runs += 1; return new Promise<void>((r) => { finish = r; }); } } });
  const [shown] = toastStore.getState().toasts;
  const first = runToastAction(shown);
  await runToastAction(shown);
  finish();
  await first;
  assert.equal(runs, 1);
});

test("toasts : un toast survolé puis poussé hors de la pile ne reste pas en pause", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  toastStore.setState({ toasts: [] });
  const vieux = toast({ tone: "success", text: "Ancien." });
  pauseToast(vieux, "survol");
  for (let i = 0; i < 3; i += 1) toast({ tone: "success", text: `Nouveau ${i}.` });
  t.mock.timers.tick(4000);
  assert.equal(toastStore.getState().toasts.length, 0, "évincé, il n'est plus survolé");
});
