// Tests pour hash-chain.ts — propriétés cryptographiques de la chaîne :
// déterminisme, sensibilité aux mutations, canonicalisation JSON.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  GENESIS_HASH,
  canonicalizePayload,
  computeEventHash,
  type EventHashInput,
} from "./hash-chain.ts";

const sample: EventHashInput = {
  prevHash: GENESIS_HASH,
  jobId: "job-1234",
  seq: 1,
  fromState: null,
  toState: "PENDING",
  payload: { intent: "do the thing", priority: 2 },
  createdAt: "2026-05-22T10:00:00.000Z",
};

describe("hash-chain — déterminisme", () => {
  it("computeEventHash est pur (même input → même output)", () => {
    const h1 = computeEventHash(sample);
    const h2 = computeEventHash(sample);
    assert.equal(h1, h2);
  });

  it("GENESIS_HASH est pinné (sha256 de 'boby-jobs-v3')", () => {
    // Pin explicite : si quelqu'un change la constante seed dans hash-chain.ts,
    // toute chaîne existante en base devient invalide. Ce test casse pour
    // forcer une décision consciente (et une migration de la chaîne).
    assert.equal(
      GENESIS_HASH,
      "3c9c3b938dfe70e5240319722de5e516d90f321420f3a7dd6ed8467ef67a9592",
    );
    assert.equal(GENESIS_HASH.length, 64);
    assert.match(GENESIS_HASH, /^[0-9a-f]{64}$/);
  });
});

describe("hash-chain — sensibilité aux mutations", () => {
  it("change si jobId change", () => {
    const a = computeEventHash(sample);
    const b = computeEventHash({ ...sample, jobId: "job-other" });
    assert.notEqual(a, b);
  });

  it("change si toState change", () => {
    const a = computeEventHash(sample);
    const b = computeEventHash({ ...sample, toState: "PARSED" });
    assert.notEqual(a, b);
  });

  it("change si payload change (même valeurs, autre clé)", () => {
    const a = computeEventHash(sample);
    const b = computeEventHash({
      ...sample,
      payload: { ...(sample.payload as object), extra: 1 },
    });
    assert.notEqual(a, b);
  });

  it("change si seq change", () => {
    const a = computeEventHash(sample);
    const b = computeEventHash({ ...sample, seq: 2 });
    assert.notEqual(a, b);
  });

  it("change si prevHash change (= maillon de la chaîne)", () => {
    const a = computeEventHash(sample);
    const b = computeEventHash({ ...sample, prevHash: "x".repeat(64) });
    assert.notEqual(a, b);
  });

  it("change si createdAt change (= horodatage non-rejouable)", () => {
    const a = computeEventHash(sample);
    const b = computeEventHash({
      ...sample,
      createdAt: "2026-05-22T10:00:00.001Z",
    });
    assert.notEqual(a, b);
  });
});

describe("hash-chain — canonicalisation JSON", () => {
  it("hash identique quel que soit l'ordre des clés dans le payload", () => {
    const a = computeEventHash({
      ...sample,
      payload: { intent: "x", priority: 2 },
    });
    const b = computeEventHash({
      ...sample,
      payload: { priority: 2, intent: "x" },
    });
    assert.equal(a, b);
  });

  it("canonicalizePayload trie les clés récursivement", () => {
    const a = canonicalizePayload({ b: 1, a: { y: 2, x: 1 } });
    const b = canonicalizePayload({ a: { x: 1, y: 2 }, b: 1 });
    assert.equal(a, b);
    assert.equal(a, '{"a":{"x":1,"y":2},"b":1}');
  });

  it("préserve l'ordre des arrays (sémantiquement significatif)", () => {
    const a = canonicalizePayload([3, 1, 2]);
    const b = canonicalizePayload([1, 2, 3]);
    assert.notEqual(a, b);
  });
});
