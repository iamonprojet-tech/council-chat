// Spec 003 — gate, déduplication et bornes de pushTrigger.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(mkdtempSync(join(tmpdir(), "boby-push-triggers-")), "test.sqlite");

const db = await import("../db.ts");
const triggers = await import("./triggers.ts");
import type { PushNotificationPayload } from "./types.ts";

let sent: PushNotificationPayload[] = [];

function subscribeDevice(): void {
  db.insertPushSubscription({
    endpoint: "https://push.example.test/abc",
    p256dh: "p256dh-test",
    auth: "auth-test",
    label: "test",
    user_agent: "node:test",
  });
}

beforeEach(() => {
  sent = [];
  triggers._resetTriggersForTest();
  triggers._setSenderForTest((p) => {
    sent.push(p);
  });
  for (const s of db.listPushSubscriptions()) db.deletePushSubscription(s.id);
  triggers.setPushTriggersEnabled(true);
});

test("triggers: défaut ON, « false » et « 0 » coupent", () => {
  db.setSetting("push.triggers.enabled", "");
  assert.equal(triggers.isPushTriggersEnabled(), true, "valeur vide = défaut ON");
  db.setSetting("push.triggers.enabled", "false");
  assert.equal(triggers.isPushTriggersEnabled(), false);
  db.setSetting("push.triggers.enabled", "0");
  assert.equal(triggers.isPushTriggersEnabled(), false);
  triggers.setPushTriggersEnabled(true);
  assert.equal(triggers.isPushTriggersEnabled(), true);
});

test("triggers: aucun envoi sans abonné", () => {
  assert.equal(triggers.pushTrigger({ title: "t", body: "b", tag: "x" }), false);
  assert.equal(sent.length, 0);
});

test("triggers: envoi avec abonné, url par défaut, corps borné à 180 caractères", () => {
  subscribeDevice();
  const long = "a".repeat(400);
  assert.equal(triggers.pushTrigger({ title: "Approbation", body: long, tag: "approval-1" }), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "Approbation");
  assert.equal(sent[0].url, "/");
  assert.equal(sent[0].tag, "approval-1");
  assert.equal(sent[0].body.length, triggers.BODY_MAX_CHARS);
  assert.ok(sent[0].body.endsWith("…"));
});

test("triggers: gate OFF → rien", () => {
  subscribeDevice();
  triggers.setPushTriggersEnabled(false);
  assert.equal(triggers.pushTrigger({ title: "t", body: "b", tag: "x" }), false);
  assert.equal(sent.length, 0);
});

test("triggers: déduplication par tag dans la fenêtre, pas au-delà", () => {
  subscribeDevice();
  const t0 = 1_000_000;
  assert.equal(triggers.pushTrigger({ title: "t", body: "b", tag: "same" }, t0), true);
  assert.equal(triggers.pushTrigger({ title: "t", body: "b", tag: "same" }, t0 + 1_000), false);
  assert.equal(triggers.pushTrigger({ title: "t", body: "b", tag: "other" }, t0 + 1_000), true);
  assert.equal(triggers.pushTrigger({ title: "t", body: "b", tag: "same" }, t0 + triggers.DEDUPE_WINDOW_MS), true);
  assert.equal(sent.length, 3);
});

test("triggers: une exception de l'émetteur est avalée", () => {
  subscribeDevice();
  triggers._setSenderForTest(() => {
    throw new Error("réseau mort");
  });
  assert.doesNotThrow(() => triggers.pushTrigger({ title: "t", body: "b", tag: "boom" }));
});
