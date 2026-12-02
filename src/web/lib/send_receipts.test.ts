import { test } from "node:test";
import assert from "node:assert/strict";
import { acknowledgesPendingSend, clearChatDrafts, confirmPendingSend, keepPendingSend, pendingSends, SEND_RECEIPTS_CHANGED } from "./send_receipts.ts";

test("la copie d’un envoi garde sa cible, ses pièces et son identifiant jusqu’au reçu exact", () => {
  const values: Record<string, string> = {};
  const store = Object.assign(values, {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => { values[key] = value; },
    removeItem: (key: string) => { delete values[key]; },
  });
  const events = new EventTarget();
  let changes = 0;
  events.addEventListener(SEND_RECEIPTS_CHANGED, () => { changes++; });
  const prevStore = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store });
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  try {
    const first = keepPendingSend("A", "Texte A", ["pièce"]);
    const second = keepPendingSend("A", "Texte B", []);
    const other = keepPendingSend("B", "Texte A", []);
    assert.ok(first && second && other);
    assert.notEqual(first.requestId, other.requestId);
    assert.deepEqual(keepPendingSend("A", "Texte A", ["pièce"]), first);
    const changed = keepPendingSend("A", "Texte A", ["autre pièce"]);
    assert.ok(changed);
    assert.notEqual(changed.requestId, first.requestId);
    values["boby.send.A.broken"] = "{";
    values["boby.send.A.bad"] = JSON.stringify({ requestId: "bad", text: 10, fileIds: [] });
    assert.deepEqual(pendingSends("A"), [first, second, changed]);
    confirmPendingSend("B", first.requestId);
    assert.deepEqual(pendingSends("B"), [other]);
    confirmPendingSend("A", first.requestId);
    assert.deepEqual(pendingSends("A"), [second, changed]);
    assert.equal(changes, 7);
    values["boby.draft.A"] = "Message de la session précédente";
    values["boby.draft.nouvelle"] = "Nouvelle demande confidentielle";
    values["boby.preference"] = "conserver";
    clearChatDrafts();
    assert.deepEqual(pendingSends("A"), []);
    assert.deepEqual(pendingSends("B"), []);
    assert.equal(values["boby.draft.A"], undefined);
    assert.equal(values["boby.draft.nouvelle"], undefined);
    assert.equal(values["boby.preference"], "conserver");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw Error("Stockage indisponible"); } });
    assert.equal(keepPendingSend("A", "Brouillon", []), null);
    assert.deepEqual(pendingSends("A"), []);
    assert.doesNotThrow(() => confirmPendingSend("A", first.requestId));
  } finally {
    if (prevStore) Object.defineProperty(globalThis, "localStorage", prevStore);
    else Reflect.deleteProperty(globalThis, "localStorage");
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});


test("la réception dans un onglet cible exclusivement la demande supprimée dans le stockage partagé", () => {
  const local = new CustomEvent(SEND_RECEIPTS_CHANGED, {detail:"boby.send.A.id-1"});
  const storage = (key: string, value: string | null): Event => Object.assign(new Event("storage"), {key,newValue:value});
  assert.equal(acknowledgesPendingSend(local, "A", "id-1"), true);
  assert.equal(acknowledgesPendingSend(local, "B", "id-1"), false);
  assert.equal(acknowledgesPendingSend(storage("boby.send.A.id-1", null), "A", "id-1"), true);
  assert.equal(acknowledgesPendingSend(storage("boby.send.A.id-1", "{}"), "A", "id-1"), false);
  assert.equal(acknowledgesPendingSend(storage("boby.send.A.id-2", null), "A", "id-1"), false);
});
