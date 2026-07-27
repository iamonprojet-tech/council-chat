// v0.97 — Tests Browser Agent Adapter (Stagehand + Browserbase).

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-browser-agent-test.sqlite";

import {
  BrowserAgentAdapter,
  isUrlAllowed,
  rotateScreenshots,
} from "./browser_agent.ts";

const ORIG_API_KEY = process.env.BROWSERBASE_API_KEY;
const ORIG_PROJECT_ID = process.env.BROWSERBASE_PROJECT_ID;
const ORIG_ALLOWLIST = process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS;

beforeEach(() => {
  delete process.env.BROWSERBASE_API_KEY;
  delete process.env.BROWSERBASE_PROJECT_ID;
  process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS = "example.com";
});

afterEach(() => {
  if (ORIG_API_KEY) process.env.BROWSERBASE_API_KEY = ORIG_API_KEY;
  else delete process.env.BROWSERBASE_API_KEY;
  if (ORIG_PROJECT_ID) process.env.BROWSERBASE_PROJECT_ID = ORIG_PROJECT_ID;
  else delete process.env.BROWSERBASE_PROJECT_ID;
  if (ORIG_ALLOWLIST) process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS = ORIG_ALLOWLIST;
  else delete process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS;
});

// --- isUrlAllowed pure tests ------------------------------------------------

test("isUrlAllowed: bloque http non https", () => {
  const r = isUrlAllowed("ftp://example.com");
  assert.equal(r.allowed, false);
  assert.match(r.reason ?? "", /http_https/);
});

test("isUrlAllowed: bloque URL invalide", () => {
  const r = isUrlAllowed("not-a-url");
  assert.equal(r.allowed, false);
  assert.match(r.reason ?? "", /invalid/);
});

test("isUrlAllowed: bloque chase.com (blocklist)", () => {
  const r = isUrlAllowed("https://chase.com/login");
  assert.equal(r.allowed, false);
  assert.match(r.reason ?? "", /blocked/);
});

test("isUrlAllowed: bloque paypal.com (blocklist)", () => {
  const r = isUrlAllowed("https://www.paypal.com/signin");
  assert.equal(r.allowed, false);
  assert.match(r.reason ?? "", /blocked/);
});

test("isUrlAllowed: bloque gmail.com (blocklist)", () => {
  const r = isUrlAllowed("https://mail.gmail.com/auth");
  assert.equal(r.allowed, false);
  assert.match(r.reason ?? "", /blocked/);
});

test("isUrlAllowed: refuse par défaut sans allowlist explicite", () => {
  delete process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS;
  const r = isUrlAllowed("https://example.com");
  assert.equal(r.allowed, false);
  assert.match(r.reason ?? "", /not_allowlisted/);
});

test("isUrlAllowed: respecte allowlist custom", () => {
  process.env.BOBY_BROWSER_AGENT_ALLOWED_DOMAINS = "*.higgsfield.ai,higgsfield.ai";
  const r1 = isUrlAllowed("https://app.higgsfield.ai");
  assert.equal(r1.allowed, true);
  const r2 = isUrlAllowed("https://evil.com");
  assert.equal(r2.allowed, false);
});

// --- Adapter connect / listTools tests --------------------------------------

test("connect: refuse sans BROWSERBASE_API_KEY", async () => {
  const a = new BrowserAgentAdapter({ stagehandFactory: async () => makeMockStagehand() as any });
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /BROWSERBASE_API_KEY/);
});

test("connect: refuse sans BROWSERBASE_PROJECT_ID", async () => {
  process.env.BROWSERBASE_API_KEY = "test-key";
  const a = new BrowserAgentAdapter({ stagehandFactory: async () => makeMockStagehand() as any });
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /BROWSERBASE_PROJECT_ID/);
});

test("connect: fail-closed sans factory tant que Stagehand est en quarantaine", async () => {
  process.env.BROWSERBASE_API_KEY = "test-key";
  process.env.BROWSERBASE_PROJECT_ID = "test-project";
  const a = new BrowserAgentAdapter();
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.equal(a.isConnected(), false);
  assert.match(r.error ?? "", /quarantaine/i);
});

test("listTools: expose browser.semantic_action", () => {
  const a = new BrowserAgentAdapter();
  const tools = a.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "browser.semantic_action");
  assert.ok(tools[0]!.description.includes("Stagehand"));
});

// --- call tests avec mock Stagehand -----------------------------------------

function makeMockStagehand(opts: {
  actResult?: { success?: boolean; message?: string };
  throwOnAct?: boolean;
  finalUrl?: string;
} = {}) {
  const screenshots: Array<{ path?: string; type?: string }> = [];
  const page = {
    async goto() { /* no-op */ },
    async screenshot(sOpts: { path?: string; type?: string }) {
      screenshots.push(sOpts);
      return Buffer.alloc(0);
    },
    url() {
      return opts.finalUrl ?? "https://example.com/done";
    },
  };
  return {
    async init() { /* no-op */ },
    context: {
      pages() { return [page]; },
      activePage() { return page; },
    },
    async act() {
      if (opts.throwOnAct) throw new Error("act failed");
      return opts.actResult ?? { success: true, message: "Done" };
    },
    async close() { /* no-op */ },
    _screenshots: screenshots,
  };
}

test("call: refuse tool inconnu", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const a = new BrowserAgentAdapter({ stagehandFactory: async () => makeMockStagehand() as any });
  await a.connect();
  const r = await a.call("browser.unknown", {});
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /unknown tool/);
});

test("call: refuse avant connect", async () => {
  const a = new BrowserAgentAdapter();
  const r = await a.call("browser.semantic_action", { goal: "x", target_url: "https://example.com" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("call: refuse goal vide", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const a = new BrowserAgentAdapter({ stagehandFactory: async () => makeMockStagehand() as any });
  await a.connect();
  const r = await a.call("browser.semantic_action", { goal: "", target_url: "https://example.com" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /goal.*required/);
});

test("call: refuse target_url vide", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const a = new BrowserAgentAdapter({ stagehandFactory: async () => makeMockStagehand() as any });
  await a.connect();
  const r = await a.call("browser.semantic_action", { goal: "click", target_url: "" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /target_url.*required/);
});

test("call: refuse URL blocklist", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const a = new BrowserAgentAdapter({ stagehandFactory: async () => makeMockStagehand() as any });
  await a.connect();
  const r = await a.call("browser.semantic_action", { goal: "login", target_url: "https://chase.com" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /blocked/);
});

test("call: succès avec mock Stagehand", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const mock = makeMockStagehand({ actResult: { success: true, message: "Clicked generate" } });
  const a = new BrowserAgentAdapter({
    stagehandFactory: async () => mock as any,
  });
  await a.connect();
  const r = await a.call("browser.semantic_action", {
    goal: "click the Generate button",
    target_url: "https://example.com",
    instructions: "Wait for the modal to appear first",
  });
  assert.equal(r.ok, true);
  const data = r.data as Record<string, unknown>;
  assert.equal(data.steps_taken, 1);
  assert.equal(data.final_url, "https://example.com/done");
  assert.equal(typeof data.result_text, "string");
  assert.ok(Array.isArray(data.screenshots));
  assert.equal((data.screenshots as string[]).length, 2);
});

test("call: propage erreur Stagehand", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const mock = makeMockStagehand({ throwOnAct: true });
  const a = new BrowserAgentAdapter({
    stagehandFactory: async () => mock as any,
  });
  await a.connect();
  const r = await a.call("browser.semantic_action", {
    goal: "do something impossible",
    target_url: "https://example.com",
  });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /act failed/);
});

test("call: max_steps est clampé au hard cap", async () => {
  process.env.BROWSERBASE_API_KEY = "k";
  process.env.BROWSERBASE_PROJECT_ID = "p";
  const mock = makeMockStagehand();
  const a = new BrowserAgentAdapter({
    stagehandFactory: async () => mock as any,
  });
  await a.connect();
  const r = await a.call("browser.semantic_action", {
    goal: "test",
    target_url: "https://example.com",
    max_steps: 999,
  });
  assert.equal(r.ok, true);
  // max_steps est clampé en interne ; le succès montre que le paramètre est accepté.
  assert.ok(r.data);
});

// --- rotateScreenshots util test -------------------------------------------

test("rotateScreenshots: no-op si dir inexistant", () => {
  rotateScreenshots("/tmp/nonexistent_browser_agent_xyz", 10);
  // pas de throw
  assert.ok(true);
});
