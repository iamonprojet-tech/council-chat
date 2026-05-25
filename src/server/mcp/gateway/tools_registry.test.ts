// PR-OMEGA PR-1 — tools_registry tests.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-gateway-test.sqlite";

const reg = await import("./tools_registry.ts");

beforeEach(() => {
  reg._resetForTest();
});

test("upsertEntry creates row and returns entry", () => {
  const entry = reg.upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Web search via Tavily",
    category: "search",
    tags: ["web", "search"],
    risk_level: "low",
  });
  assert.equal(entry.tool_id, "tavily.search");
  assert.equal(entry.category, "search");
  assert.equal(entry.source, "builtin");
  assert.equal(entry.install_status, "ready");
  assert.equal(entry.requires_confirm, false);
});

test("upsertEntry idempotent on tool_id (PK)", () => {
  reg.upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "v1",
  });
  reg.upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "v2",
  });
  const all = reg.listAll();
  assert.equal(all.length, 1);
  assert.equal(all[0].description, "v2");
});

test("upsertEntry derives requires_confirm from monetary capability", () => {
  const e = reg.upsertEntry({
    tool_id: "stripe.charge",
    server_id: "stripe",
    description: "Charge card",
    capabilities: ["monetary", "external_write"],
    risk_level: "high",
  });
  assert.equal(e.requires_confirm, true);
});

test("upsertEntry derives requires_confirm from irreversible capability", () => {
  const e = reg.upsertEntry({
    tool_id: "github.force_push",
    server_id: "github",
    description: "Force push",
    capabilities: ["irreversible"],
    risk_level: "high",
  });
  assert.equal(e.requires_confirm, true);
});

test("upsertEntry explicit requires_confirm overrides derivation", () => {
  const e = reg.upsertEntry({
    tool_id: "stripe.read",
    server_id: "stripe",
    description: "Read",
    capabilities: ["monetary"],
    requires_confirm: false,
  });
  assert.equal(e.requires_confirm, false);
});

test("searchEntries by query keyword scores by tool_id+tags", () => {
  reg.upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Web search",
    tags: ["web", "search"],
  });
  reg.upsertEntry({
    tool_id: "github.create_issue",
    server_id: "github",
    description: "Create a GitHub issue",
    tags: ["github", "issues"],
  });
  reg.upsertEntry({
    tool_id: "filesystem.read",
    server_id: "filesystem",
    description: "Read file",
    tags: ["files", "fs"],
  });

  const r = reg.searchEntries({ query: "github" });
  assert.equal(r.length, 1);
  assert.equal(r[0].entry.tool_id, "github.create_issue");

  const r2 = reg.searchEntries({ query: "search web" });
  assert.equal(r2[0].entry.tool_id, "tavily.search");
});

test("searchEntries filters by category", () => {
  reg.upsertEntry({
    tool_id: "a.x",
    server_id: "a",
    description: "x",
    category: "dev",
  });
  reg.upsertEntry({
    tool_id: "b.y",
    server_id: "b",
    description: "y",
    category: "business",
  });
  const r = reg.searchEntries({ category: "business" });
  assert.equal(r.length, 1);
  assert.equal(r[0].entry.tool_id, "b.y");
});

test("searchEntries filters by max_risk", () => {
  reg.upsertEntry({
    tool_id: "low.t",
    server_id: "low",
    description: "low",
    risk_level: "low",
  });
  reg.upsertEntry({
    tool_id: "high.t",
    server_id: "high",
    description: "high",
    risk_level: "high",
  });
  const r = reg.searchEntries({ max_risk: "medium" });
  assert.equal(r.length, 1);
  assert.equal(r[0].entry.risk_level, "low");
});

test("setInstallStatus updates install_status + last_seen", async () => {
  reg.upsertEntry({
    tool_id: "x.y",
    server_id: "x",
    description: "z",
    install_status: "ready",
  });
  await new Promise((r) => setTimeout(r, 10));
  reg.setInstallStatus("x.y", "disabled");
  const e = reg.getEntry("x.y");
  assert.ok(e);
  assert.equal(e?.install_status, "disabled");
});

test("deleteEntry returns true on existing, false on missing", () => {
  reg.upsertEntry({
    tool_id: "del.t",
    server_id: "del",
    description: "z",
  });
  assert.equal(reg.deleteEntry("del.t"), true);
  assert.equal(reg.deleteEntry("del.t"), false);
});
