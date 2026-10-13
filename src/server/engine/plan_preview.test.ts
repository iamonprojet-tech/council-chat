import { strict as assert } from "node:assert";
import { test } from "node:test";
import { extractEnginePlanPreview } from "./plan_preview.ts";

test("extrait uniquement le plan consolidé lisible par le juge humain", () => {
  const content = "🧠 Planification…\n\n📋 **Plan** (Claude + Codex) :\n1. Lire\n2. Tester\n\n⏸️ **Plan en attente**";
  assert.equal(extractEnginePlanPreview(content), "(Claude + Codex) :\n1. Lire\n2. Tester");
});

test("refuse un message sans plan concret", () => {
  assert.equal(extractEnginePlanPreview("🧠 Le council planifie…"), null);
  assert.equal(extractEnginePlanPreview("📋 **Plan** :   "), null);
});
