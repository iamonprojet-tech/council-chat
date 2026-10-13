// Spec 021 — helpers purs de l'écran « Fonctions » et contrat client de
// /api/settings/features.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  confirmTitle,
  dependencyNote,
  groupFeatures,
  needsConfirmation,
  replaceFeature,
  restartNote,
  type FeatureState,
} from "./feature_settings.ts";

function feature(over: Partial<FeatureState>): FeatureState {
  return {
    key: "k", label: "L", description: "D", group: "essentiel",
    restart_required: false, requires: null, enabled: false, restart_pending: false,
    ...over,
  };
}

const engine = feature({ key: "engine.enabled", label: "Mode Projet", group: "avance" });
const plan = feature({ key: "engine.plan_approval.enabled", label: "Valider le plan", requires: "engine.enabled" });
const daemon = feature({ key: "autonomy.daemon.enabled", label: "Surveillance", group: "avance", restart_required: true });

test("groupFeatures sépare Essentiel et Avancé en gardant l'ordre", () => {
  assert.deepEqual(groupFeatures([engine, plan, daemon]), { essentiel: [plan], avance: [engine, daemon] });
});

test("needsConfirmation : avancé seulement", () => {
  assert.equal(needsConfirmation(engine), true);
  assert.equal(needsConfirmation(plan), false);
});

test("dependencyNote : signalée tant que le réglage parent est éteint", () => {
  assert.equal(dependencyNote(plan, [engine, plan]), "Sans effet tant que « Mode Projet » est éteint.");
  assert.equal(dependencyNote(plan, [{ ...engine, enabled: true }, plan]), null);
  assert.equal(dependencyNote(engine, [engine, plan]), null);
  assert.equal(dependencyNote(plan, [plan]), null);
});

test("restartNote : en attente, requis, ou rien", () => {
  assert.equal(restartNote({ ...daemon, restart_pending: true }), "Redémarre boby pour appliquer ce changement.");
  assert.equal(restartNote(daemon), "Prend effet au prochain redémarrage de boby.");
  assert.equal(restartNote(plan), null);
});

test("confirmTitle et replaceFeature", () => {
  assert.equal(confirmTitle(engine, true), "Allumer « Mode Projet » ?");
  assert.equal(confirmTitle(engine, false), "Éteindre « Mode Projet » ?");
  const updated = { ...engine, enabled: true };
  assert.deepEqual(replaceFeature([engine, plan], updated), [updated, plan]);
});

test("api.features : GET puis POST { key, value, confirm } sur /api/settings/features", async () => {
  const calls: Array<{ url: string; method?: string; body?: string }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
    return new Response(JSON.stringify({ ok: true, features: [], changed: true, feature: engine }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  try {
    const { api } = await import("./api.ts");
    await api.features.list();
    await api.features.set("engine.enabled", true, true);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls[0]!.url, "/api/settings/features");
  assert.equal(calls[0]!.method, undefined);
  assert.equal(calls[1]!.method, "POST");
  assert.deepEqual(JSON.parse(calls[1]!.body!), { key: "engine.enabled", value: true, confirm: true });
});
