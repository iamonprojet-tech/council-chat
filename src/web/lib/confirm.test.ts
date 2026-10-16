import { strict as assert } from "node:assert";
import { test } from "node:test";

import { confirm, confirmStore, runConfirm, settleConfirm } from "./confirm.ts";

const open = () => confirmStore.getState().request!;

test("confirm : la réponse arrive en ligne ; Annuler → false, Confirmer → true", async () => {
  const no = confirm({ title: "Archiver ?" });
  settleConfirm(false);
  assert.equal(await no, false);
  const yes = confirm({ title: "Archiver ?" });
  await runConfirm(open());
  assert.equal(await yes, true);
  assert.equal(confirmStore.getState().request, null);
});

test("confirm : une nouvelle question remplace celle restée sans réponse", async () => {
  const first = confirm({ title: "A" });
  const second = confirm({ title: "B" });
  assert.equal(await first, false);
  assert.equal(open().title, "B");
  settleConfirm(false);
  assert.equal(await second, false);
});

test("confirm avec action : attente, puis « fait » ; fermer pendant l'attente est sans effet ; un échec reste affiché", async () => {
  let finish!: () => void;
  const answer = confirm({ title: "Tout arrêter ?", onConfirm: () => new Promise<void>((r) => { finish = r; }) });
  const running = runConfirm(open());
  assert.equal(confirmStore.getState().phase, "running");
  settleConfirm(false);
  assert.ok(confirmStore.getState().request, "pas de fermeture pendant l'action");
  assert.equal(await confirm({ title: "autre" }), false, "pas de nouvelle question pendant l'action");
  finish();
  await running;
  assert.equal(confirmStore.getState().phase, "done");
  settleConfirm(false);
  assert.ok(confirmStore.getState().request, "« fait » reste affiché ses 600 ms, même après Échap");
  settleConfirm(true);
  assert.equal(await answer, true, "l'action a eu lieu : la réponse est oui");

  const failing = confirm({ title: "Envoyer ?", onConfirm: async () => { throw new Error("Réseau coupé"); } });
  await runConfirm(open());
  assert.deepEqual([confirmStore.getState().phase, confirmStore.getState().error], [null, "Réseau coupé"]);
  settleConfirm(false);
  assert.equal(await failing, false);
});
