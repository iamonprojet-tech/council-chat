// Tests unitaires PR-WIRE-5IA — helpers du client OpenRouter partagé.
//
// On vise ici les fonctions pures qu'on peut tester sans réseau :
//   - splitThinkTags (extraction <think>…</think> en streaming)
//   - resolveRoute (priorité clé directe → OpenRouter → mock)
//
// L'intégration HTTP réelle est validée par le smoke test e2e.

import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveRoute, splitThinkTags } from "./openrouter_base.ts";

test("splitThinkTags — contenu sans balise", () => {
  const r = splitThinkTags("hello world", false);
  assert.equal(r.visible, "hello world");
  assert.equal(r.thinking, "");
  assert.equal(r.inThinkTag, false);
});

test("splitThinkTags — un bloc <think>…</think> complet", () => {
  const r = splitThinkTags("Bonjour <think>je réfléchis</think> et voici la réponse.", false);
  assert.equal(r.visible, "Bonjour  et voici la réponse.");
  assert.equal(r.thinking, "je réfléchis");
  assert.equal(r.inThinkTag, false);
});

test("splitThinkTags — balise ouverte sur deux chunks", () => {
  const c1 = splitThinkTags("Voici <think>début du raisonn", false);
  assert.equal(c1.visible, "Voici ");
  assert.equal(c1.thinking, "début du raisonn");
  assert.equal(c1.inThinkTag, true);

  const c2 = splitThinkTags("ement</think> et conclusion.", c1.inThinkTag);
  assert.equal(c2.visible, " et conclusion.");
  assert.equal(c2.thinking, "ement");
  assert.equal(c2.inThinkTag, false);
});

test("splitThinkTags — plusieurs blocs <think> dans le même chunk", () => {
  const r = splitThinkTags("A<think>1</think>B<think>2</think>C", false);
  assert.equal(r.visible, "ABC");
  assert.equal(r.thinking, "12");
});

test("splitThinkTags — chaîne vide", () => {
  const r = splitThinkTags("", true);
  assert.equal(r.visible, "");
  assert.equal(r.thinking, "");
  assert.equal(r.inThinkTag, true); // état préservé
});

test("resolveRoute — clé directe prioritaire", () => {
  const route = resolveRoute({
    directKey: "sk-direct",
    directBaseUrl: "https://api.example.com/v1",
    directModel: "example-pro",
    openRouterModel: "example/pro",
    providerLabel: "Example",
  });
  assert.equal(route.kind, "direct");
  assert.equal(route.apiKey, "sk-direct");
  assert.equal(route.model, "example-pro");
  assert.ok(route.providerLabel.includes("clé directe"));
});

test("resolveRoute — fallback OpenRouter quand pas de clé directe", () => {
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  try {
    const route = resolveRoute({
      directKey: "",
      directBaseUrl: "https://api.example.com/v1",
      directModel: "example-pro",
      openRouterModel: "example/pro",
      providerLabel: "Example",
    });
    assert.equal(route.kind, "openrouter");
    assert.equal(route.apiKey, "sk-or-test");
    assert.equal(route.model, "example/pro");
    assert.ok(route.providerLabel.includes("OpenRouter"));
  } finally {
    if (prev === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prev;
  }
});

test("resolveRoute — mock quand aucune clé", () => {
  const prev = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    const route = resolveRoute({
      directKey: "",
      directBaseUrl: "https://api.example.com/v1",
      directModel: "example-pro",
      openRouterModel: "example/pro",
      providerLabel: "Example",
    });
    assert.equal(route.kind, "mock");
    assert.equal(route.apiKey, "");
    assert.ok(route.providerLabel.includes("mock"));
  } finally {
    if (prev !== undefined) process.env.OPENROUTER_API_KEY = prev;
  }
});

test("resolveRoute — override modèle OpenRouter respecté", () => {
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  try {
    const route = resolveRoute({
      directKey: "",
      directBaseUrl: "https://api.example.com/v1",
      directModel: "example-pro",
      openRouterModel: "example/pro",
      openRouterModelOverride: "example/pro-override",
      providerLabel: "Example",
    });
    assert.equal(route.kind, "openrouter");
    assert.equal(route.model, "example/pro-override");
  } finally {
    if (prev === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prev;
  }
});
