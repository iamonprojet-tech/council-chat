import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-dev-tools-registry-test.sqlite";

const reg = await import("../tools_registry.ts");
const gateway = await import("../gateway.ts");

beforeEach(() => {
  reg._resetForTest();
});

test("gateway registers dedicated local dev adapters", () => {
  const servers = gateway.listKnownServers();
  assert.ok(servers.includes("git" as never));
  assert.ok(servers.includes("gh" as never));
  assert.ok(servers.includes("npm" as never));
  assert.equal(gateway.getAdapter("git" as never)?.listTools()[0]?.name, "git.commit");
  assert.equal(gateway.getAdapter("gh" as never)?.listTools()[0]?.name, "gh.create_pr");
  assert.equal(gateway.getAdapter("npm" as never)?.listTools()[0]?.name, "npm.test");
});

test("registry forces human confirmation for local dev tools", () => {
  const git = reg.upsertEntry({
    tool_id: "git.commit",
    server_id: "git",
    description: "Commit",
    risk_level: "low",
    requires_confirm: false,
  });
  const gh = reg.upsertEntry({
    tool_id: "gh.create_pr",
    server_id: "gh",
    description: "PR",
    risk_level: "low",
    requires_confirm: false,
  });
  const npm = reg.upsertEntry({
    tool_id: "npm.test",
    server_id: "npm",
    description: "Test",
    risk_level: "low",
    requires_confirm: false,
  });

  assert.equal(git.requires_confirm, true);
  assert.equal(git.risk_level, "high");
  assert.equal(gh.requires_confirm, true);
  assert.equal(gh.risk_level, "high");
  assert.equal(npm.requires_confirm, true);
  assert.equal(npm.risk_level, "medium");
});
