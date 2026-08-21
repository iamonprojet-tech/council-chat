// P0 : ?v3=1 et ?v3=monolith ne doivent jamais rendre le cockpit
// avant la fin de whoami. Anon => Login, comme la route normale.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  classifyWhoami,
  previewKeyboardInteractive,
  resolveClassroomAuthGate,
  resolveV3AuthGate,
} from "./v3_auth_gate.ts";

const APP = resolve(import.meta.dirname, "../App.tsx");
const API = resolve(import.meta.dirname, "./api.ts");

test("whoami : 401 anonyme ≠ 5xx/réseau/timeout", () => {
  assert.equal(classifyWhoami({ authenticated: true }), "authed");
  assert.equal(classifyWhoami({ authenticated: false, httpStatus: 401 }), "anon");
  assert.equal(classifyWhoami({ authenticated: false, httpStatus: 500 }), "error");
  assert.equal(classifyWhoami({ authenticated: false, timed_out: true, httpStatus: 504 }), "error");
  assert.equal(classifyWhoami({ authenticated: false, network_error: true, httpStatus: 0 }), "error");
});

test("classroom : whoami en cours / anon / error bloquent le panel", () => {
  assert.equal(resolveClassroomAuthGate("checking"), "checking");
  assert.equal(resolveClassroomAuthGate("anon"), "login");
  assert.equal(resolveClassroomAuthGate("error"), "auth_error");
  assert.equal(resolveClassroomAuthGate("authed"), "classroom");
});

test("v3 : whoami en cours / error => jamais CockpitShell ni monolith ni Login", () => {
  assert.equal(resolveV3AuthGate("checking", "1"), "checking");
  assert.equal(resolveV3AuthGate("checking", "monolith"), "checking");
  assert.equal(resolveV3AuthGate("error", "1"), "auth_error");
  assert.equal(resolveV3AuthGate("error", "monolith"), "auth_error");
});

test("v3 : non authentifié => Login, comme la route normale", () => {
  assert.equal(resolveV3AuthGate("anon", "1"), "login");
  assert.equal(resolveV3AuthGate("anon", "monolith"), "login");
  assert.equal(resolveV3AuthGate("anon", ""), "login");
});

test("v3 : authentifié => UI fonctionnelle, pas CockpitShell fictif", () => {
  assert.equal(resolveV3AuthGate("authed", "1"), "continue");
  assert.equal(resolveV3AuthGate("authed", "monolith"), "preview");
  assert.equal(resolveV3AuthGate("authed", ""), "continue");
});

test("preview clavier : placeholder inert, aucun contrôle", () => {
  assert.equal(previewKeyboardInteractive(), false);
  const src = readFileSync(APP, "utf8");
  const start = src.indexOf('authGate === "preview"');
  const end = src.indexOf("if (uiClaude)");
  assert.ok(start >= 0 && end > start);
  const preview = src.slice(start, end);
  assert.match(preview, /inert/);
  assert.match(preview, /data-testid="v3-monolith-preview"/);
  assert.doesNotMatch(preview, /<button|<input|<textarea|<select|onKeyDown|onClick|BobyClaudeThemeV3Monolith/);
});

test("Classroom garde la priorité sur une preview V3 après authentification", () => {
  const src = readFileSync(APP, "utf8");
  const classroom = src.indexOf("if (classroomFlag)");
  const v3 = src.indexOf("const authGate = resolveV3AuthGate");
  assert.ok(classroom >= 0 && v3 > classroom);
});

test("App.tsx : classroom et v3 passent par whoami ; pas de CockpitShell live", () => {
  const src = readFileSync(APP, "utf8");
  assert.match(src, /resolveV3AuthGate\(\s*authState\s*,\s*v3Flag\s*\)/);
  assert.match(src, /resolveClassroomAuthGate/);
  assert.doesNotMatch(src, /if \(classroomFlag\) return <Suspense[^>]*><ClassroomPanel/);
  assert.doesNotMatch(src, /return <CockpitShell/);
  assert.match(src, /Preview non interactive/);
  assert.match(src, /data-testid="v3-monolith-preview"/);
  assert.match(src, /inert/);
  assert.doesNotMatch(src, /BobyClaudeThemeV3Monolith/);
  assert.match(src, /Réessayer/);
  assert.match(src, /classifyWhoami/);
  assert.equal(previewKeyboardInteractive(), false);
  assert.match(readFileSync(API, "utf8"), /WHOAMI_TIMEOUT_MS/);
  assert.match(readFileSync(API, "utf8"), /network_error/);
});

test("whoami : statut absent ou incohérent n'invente jamais une session", () => {
  // Aucun statut HTTP : la réponse ne prouve rien, on refuse fail-closed.
  assert.equal(classifyWhoami({ authenticated: false }), "error");
  // 200 sans erreur : anonyme franc.
  assert.equal(classifyWhoami({ authenticated: false, httpStatus: 200 }), "anon");
  // 200 avec message d'erreur : le corps prime, mais reste anonyme.
  assert.equal(classifyWhoami({ authenticated: false, httpStatus: 200, error: "vide" }), "anon");
  // 4xx non 401 accompagné d'un message : erreur d'auth, pas anonymat.
  assert.equal(classifyWhoami({ authenticated: false, httpStatus: 403, error: "refusé" }), "error");
  // 4xx sans message : anonyme.
  assert.equal(classifyWhoami({ authenticated: false, httpStatus: 403 }), "anon");
  // Session valide mais réponse tronquée par un timeout : jamais "authed".
  assert.equal(classifyWhoami({ authenticated: true, timed_out: true, httpStatus: 504 }), "error");
});
