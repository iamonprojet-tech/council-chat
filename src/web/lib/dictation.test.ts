// Spec 004 — module de dictée testé sous node avec un faux SpeechRecognition.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { isDictationSupported, startDictation, dictationLang, type SpeechRecognitionLike } from "./dictation.ts";

class FakeRecognition implements SpeechRecognitionLike {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: SpeechRecognitionLike["onend"] = null;
  started = 0;
  stopped = 0;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start(): void {
    this.started++;
  }
  stop(): void {
    this.stopped++;
    this.onend?.();
  }
  emit(results: Array<{ text: string; final: boolean }>, resultIndex = 0): void {
    const list = results.map((r) => ({ isFinal: r.final, length: 1, 0: { transcript: r.text } }));
    this.onresult?.({ resultIndex, results: list });
  }
}

const g = globalThis as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };

beforeEach(() => {
  FakeRecognition.instances = [];
  delete g.SpeechRecognition;
  delete g.webkitSpeechRecognition;
});
afterEach(() => {
  delete g.SpeechRecognition;
  delete g.webkitSpeechRecognition;
});

function collect() {
  const out = { interim: [] as string[], final: [] as string[], ended: [] as Array<string | null> };
  const handlers = {
    onInterim: (t: string) => out.interim.push(t),
    onFinal: (t: string) => out.final.push(t),
    onEnd: (e: string | null) => out.ended.push(e),
  };
  return { out, handlers };
}

test("dictation: support détecté via SpeechRecognition ou le préfixe webkit", () => {
  assert.equal(isDictationSupported(), false);
  g.webkitSpeechRecognition = FakeRecognition;
  assert.equal(isDictationSupported(), true);
  delete g.webkitSpeechRecognition;
  g.SpeechRecognition = FakeRecognition;
  assert.equal(isDictationSupported(), true);
});

test("dictation: sans API, startDictation renvoie null", () => {
  const { handlers } = collect();
  assert.equal(startDictation(handlers), null);
});

test("dictation: langue fr par défaut, locale fr conservée", () => {
  assert.equal(dictationLang(undefined), "fr-FR");
  assert.equal(dictationLang("en-US"), "fr-FR");
  assert.equal(dictationLang("fr-CA"), "fr-CA");
});

test("dictation: configure la reconnaissance et la démarre une seule fois", () => {
  g.SpeechRecognition = FakeRecognition;
  const { handlers } = collect();
  const session = startDictation(handlers, "fr-FR");
  assert.ok(session);
  assert.equal(FakeRecognition.instances.length, 1);
  const rec = FakeRecognition.instances[0];
  assert.equal(rec.lang, "fr-FR");
  assert.equal(rec.continuous, true);
  assert.equal(rec.interimResults, true);
  assert.equal(rec.started, 1);
});

test("dictation: finaux vers onFinal, intermédiaires vers onInterim", () => {
  g.SpeechRecognition = FakeRecognition;
  const { out, handlers } = collect();
  startDictation(handlers);
  const rec = FakeRecognition.instances[0];
  rec.emit([{ text: "bonjour ", final: false }]);
  rec.emit([{ text: "bonjour boby", final: true }, { text: "fais le", final: false }]);
  rec.emit([{ text: "   ", final: true }]);
  assert.deepEqual(out.final, ["bonjour boby"]);
  assert.deepEqual(out.interim, ["bonjour", "fais le", ""]);
});

test("dictation: stop arrête la reconnaissance et termine sans erreur, une seule fois", () => {
  g.SpeechRecognition = FakeRecognition;
  const { out, handlers } = collect();
  const session = startDictation(handlers);
  session?.stop();
  session?.stop();
  const rec = FakeRecognition.instances[0];
  assert.equal(rec.stopped, 2);
  assert.deepEqual(out.ended, [null], "onEnd une seule fois");
});

test("dictation: erreur lisible remontée à la fin, no-speech ignoré", () => {
  g.SpeechRecognition = FakeRecognition;
  const { out, handlers } = collect();
  startDictation(handlers);
  const rec = FakeRecognition.instances[0];
  rec.onerror?.({ error: "no-speech" });
  rec.onerror?.({ error: "not-allowed" });
  rec.onend?.();
  assert.equal(out.ended.length, 1);
  assert.match(out.ended[0] ?? "", /Micro refusé/);
  FakeRecognition.instances = [];
  const second = collect();
  startDictation(second.handlers);
  FakeRecognition.instances[0].onerror?.({ error: "quelque-chose" });
  FakeRecognition.instances[0].onend?.();
  assert.match(second.out.ended[0] ?? "", /Dictée en erreur \(quelque-chose\)/);
});
