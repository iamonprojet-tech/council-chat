// Spec 006 — helpers purs de la bannière, contrat client des routes
// /api/questions, et câblage visible (bannière sous le fil, réglages).

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ANSWER_MAX_CHARS, answerDraftError, askedAgo, questionsQuery } from "./ask_human.ts";

type FetchCall = { url: string; method?: string; body?: string };

async function captureFetch(run: (api: typeof import("./api.ts").api) => Promise<void>): Promise<FetchCall[]> {
  const calls: FetchCall[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
    return new Response(JSON.stringify({ ok: true, questions: [], enabled: false, auto_resume: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  try {
    const { api } = await import("./api.ts");
    await run(api);
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls;
}

test("answerDraftError : vide refusé, 2 000 caractères acceptés, 2 001 refusés", () => {
  assert.match(answerDraftError("") ?? "", /Écris une réponse/);
  assert.match(answerDraftError("   ") ?? "", /Écris une réponse/);
  assert.equal(answerDraftError(` ${"a".repeat(ANSWER_MAX_CHARS)} `), null);
  assert.match(answerDraftError("a".repeat(ANSWER_MAX_CHARS + 1)) ?? "", /trop longue \(2001\/2000/);
});

test("questionsQuery encode statut et conversation", () => {
  assert.equal(questionsQuery({}), "");
  assert.equal(questionsQuery({ status: "pending" }), "?status=pending");
  assert.equal(questionsQuery({ status: "pending", conversationId: "a b" }), "?status=pending&conversation_id=a+b");
});

test("askedAgo : minutes, heures, jours", () => {
  const t0 = Date.parse("2026-10-13T10:00:00.000Z");
  assert.equal(askedAgo("2026-10-13T09:59:30.000Z", t0), "à l'instant");
  assert.equal(askedAgo("2026-10-13T09:15:00.000Z", t0), "il y a 45 min");
  assert.equal(askedAgo("2026-10-12T20:00:00.000Z", t0), "il y a 14 h");
  assert.equal(askedAgo("2026-10-10T10:00:00.000Z", t0), "il y a 3 j");
  assert.equal(askedAgo("pas une date", t0), "à l'instant");
});

test("le client appelle les routes de la spec avec les bons verbes et corps", async () => {
  const calls = await captureFetch(async (api) => {
    await api.questions.list({ status: "pending", conversationId: "conv-1" });
    await api.questions.answer("q/1", "bleu");
    await api.questions.settings();
    await api.questions.setSettings({ enabled: true });
  });
  assert.deepEqual(calls, [
    { url: "/api/questions?status=pending&conversation_id=conv-1", method: undefined, body: undefined },
    { url: "/api/questions/q%2F1/answer", method: "POST", body: JSON.stringify({ answer: "bleu" }) },
    { url: "/api/questions/settings", method: undefined, body: undefined },
    { url: "/api/questions/settings", method: "POST", body: JSON.stringify({ enabled: true }) },
  ]);
});

test("la bannière est rendue sous le fil en texte brut et les réglages sont exposés", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  const thread = read("src/web/components/ChatThread.tsx");
  assert.match(thread, /import \{ QuestionBanner \}/);
  assert.equal((thread.match(/\{questionBanner\}/g) ?? []).length, 2, "rendu direct ET virtualisé");
  const banner = read("src/web/components/QuestionBanner.tsx");
  assert.match(banner, /className="question-banner__text">\{question\.question\}</, "la question est un nœud texte");
  assert.match(banner, /export function QuestionCard\(/, "carte présentationnelle rendue par le laboratoire SSR");
  assert.doesNotMatch(banner, /dangerouslySetInnerHTML|ReactMarkdown/);
  assert.match(banner, /api\.questions\.answer\(/);
  assert.match(banner, /maxLength=\{ANSWER_MAX_CHARS\}/);
  const settings = read("src/web/components/SettingsPanel.tsx");
  assert.match(settings, /<AskHumanSettings \/>/);
  assert.match(read("src/web/components/AskHumanSettings.tsx"), /api\.questions\.setSettings\(/);
});
