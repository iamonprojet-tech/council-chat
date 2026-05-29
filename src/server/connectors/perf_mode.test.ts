// PR-C v0.89.1 — tests perf_mode helpers (toggle, provider config, cache, retry).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-perfmode-test.sqlite";

const pm = await import("./perf_mode.ts");
const { db } = await import("../db.ts");

beforeEach(() => {
  db.exec("DELETE FROM settings WHERE key='perf_mode.enabled'");
});

test("isPerfModeEnabled defaults to true", () => {
  assert.equal(pm.isPerfModeEnabled(), true);
});

test("setPerfModeEnabled persists in DB", () => {
  pm.setPerfModeEnabled(false);
  assert.equal(pm.isPerfModeEnabled(), false);
  pm.setPerfModeEnabled(true);
  assert.equal(pm.isPerfModeEnabled(), true);
});

test("buildProviderConfig returns SOTA mai 2026 keys when on", () => {
  const cfg = pm.buildProviderConfig(true);
  assert.ok(cfg);
  assert.equal(cfg!.sort, "throughput");
  assert.equal(cfg!.allow_fallbacks, true);
  assert.equal(cfg!.require_parameters, true);
  // `quantizations` retiré de buildProviderConfig le 2026-05-25 (OpenRouter
  // renvoyait 404 sur les modèles sans bf16/fp16 dispo, cf. perf_mode.ts).
  // Le champ ne doit PLUS être présent — assertion alignée sur le comportement voulu.
  assert.equal(cfg!.quantizations, undefined);
  assert.equal(cfg!.data_collection, "deny");
});

test("buildProviderConfig returns null when off", () => {
  assert.equal(pm.buildProviderConfig(false), null);
});

test("applyCacheControlAnthropic mutates system message for Claude in perf mode", () => {
  const messages: Array<{ role: string; content: string | unknown[] }> = [
    { role: "system", content: "BOBY_CONTEXT" },
    { role: "user", content: "hi" },
  ];
  pm.applyCacheControlAnthropic(messages, "anthropic/claude-opus-4.7", true);
  assert.ok(Array.isArray(messages[0].content));
  const sysFirst = (messages[0].content as Array<{ type: string; cache_control?: { type: string } }>)[0];
  assert.equal(sysFirst.type, "text");
  assert.deepEqual(sysFirst.cache_control, { type: "ephemeral" });
});

test("applyCacheControlAnthropic skips non-Claude models", () => {
  const messages: Array<{ role: string; content: string | unknown[] }> = [
    { role: "system", content: "x" },
  ];
  pm.applyCacheControlAnthropic(messages, "google/gemini-2.5-pro", true);
  assert.equal(messages[0].content, "x");
});

test("applyCacheControlAnthropic skips when perf mode off", () => {
  const messages: Array<{ role: string; content: string | unknown[] }> = [
    { role: "system", content: "x" },
  ];
  pm.applyCacheControlAnthropic(messages, "anthropic/claude-opus-4.7", false);
  assert.equal(messages[0].content, "x");
});

test("modelSupportsReasoning detects Claude/GPT/Gemini/Grok/DeepSeek/GLM/Qwen", () => {
  assert.equal(pm.modelSupportsReasoning("anthropic/claude-opus-4-7"), true);
  assert.equal(pm.modelSupportsReasoning("openai/gpt-5.5"), true);
  assert.equal(pm.modelSupportsReasoning("google/gemini-3.5-flash"), true);
  assert.equal(pm.modelSupportsReasoning("x-ai/grok-4.3"), true);
  assert.equal(pm.modelSupportsReasoning("deepseek/deepseek-v4-flash"), true);
  assert.equal(pm.modelSupportsReasoning("z-ai/glm-5.1"), true);
  assert.equal(pm.modelSupportsReasoning("qwen/qwen-3.5-plus"), true);
  assert.equal(pm.modelSupportsReasoning("meta/llama-4-maverick"), false);
});

test("effectiveReasoningEffort returns high in perf mode for compatible models", () => {
  assert.equal(pm.effectiveReasoningEffort("anthropic/claude-opus-4.7", true, "low"), "high");
  assert.equal(pm.effectiveReasoningEffort("meta/llama-4", true, "low"), "low");
  assert.equal(pm.effectiveReasoningEffort("anthropic/claude-opus-4.7", false, "low"), "low");
  assert.equal(pm.effectiveReasoningEffort("anthropic/claude-opus-4.7", false, undefined), "medium");
});

test("retryWithBackoff réussit sur 1ère tentative", async () => {
  let n = 0;
  const r = await pm.retryWithBackoff(async () => {
    n++;
    return "ok";
  });
  assert.equal(r, "ok");
  assert.equal(n, 1);
});

test("retryWithBackoff retry sur erreurs récupérables jusqu'à succès", async () => {
  let n = 0;
  const r = await pm.retryWithBackoff(
    async () => {
      n++;
      if (n < 3) throw new Error("HTTP 503 retriable");
      return "ok";
    },
    { maxAttempts: 5 },
  );
  assert.equal(r, "ok");
  assert.equal(n, 3);
});

test("retryWithBackoff skip retry sur isFatal", async () => {
  let n = 0;
  await assert.rejects(
    () =>
      pm.retryWithBackoff(
        async () => {
          n++;
          throw new Error("HTTP 403");
        },
        { maxAttempts: 5, isFatal: pm.isFatalHttp },
      ),
    /403/,
  );
  assert.equal(n, 1);
});

test("retryWithBackoff abandonne après maxAttempts", async () => {
  let n = 0;
  await assert.rejects(
    () =>
      pm.retryWithBackoff(
        async () => {
          n++;
          throw new Error("HTTP 503 retriable");
        },
        { maxAttempts: 3 },
      ),
    /503/,
  );
  assert.equal(n, 3);
});

test("isFatalHttp recognizes 401/403/404 always fatal", () => {
  assert.equal(pm.isFatalHttp(new Error("HTTP 401")), true);
  assert.equal(pm.isFatalHttp(new Error("HTTP 403 forbidden")), true);
  assert.equal(pm.isFatalHttp(new Error("HTTP 404 not found")), true);
  assert.equal(pm.isFatalHttp(new Error("HTTP 502")), false);
  assert.equal(pm.isFatalHttp(new Error("network error")), false);
});

test("isFatalHttp distinguishes user abort vs timeout abort", () => {
  // PR-V099 — sans userSignal, l'abort est PAS fatal (timeout interne → retry possible)
  assert.equal(pm.isFatalHttp(new Error("aborted")), false);
  assert.equal(pm.isFatalHttp(new Error("AbortError: signal aborted")), false);

  // Si userSignal.aborted = true, l'abort est fatal (utilisateur a annulé)
  const ctrl = new AbortController();
  ctrl.abort();
  assert.equal(pm.isFatalHttp(new Error("aborted"), ctrl.signal), true);
  assert.equal(pm.isFatalHttp(new Error("AbortError"), ctrl.signal), true);

  // Si userSignal présent mais pas aborted, le timeout interne reste retry-able
  const ctrl2 = new AbortController();
  assert.equal(pm.isFatalHttp(new Error("aborted"), ctrl2.signal), false);

  // 401 reste fatal même avec userSignal pas aborté
  assert.equal(pm.isFatalHttp(new Error("HTTP 401"), ctrl2.signal), true);
});
