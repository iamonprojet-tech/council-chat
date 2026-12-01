import assert from "node:assert/strict";
import { test } from "node:test";
import { shownName } from "./registry_name.ts";

test("vrai nom conservé ; identifiant technique remplacé par la description coupée proprement", () => {
  assert.equal(shownName({ title: "Ankra Docs", description: "Docs." }), "Ankra Docs");
  assert.equal(shownName({ title: "com.cloudflare.mcp/mcp", description: "Documentation Cloudflare. Plus de détails ici." }), "Documentation Cloudflare");
  const n = shownName({ title: "io.x/y", description: "Remote MCP server for Tandem docs, install guides, and many other things that go on" });
  assert.ok(n.endsWith("…") && n.length <= 61 && !/[,\s]…$/.test(n), n);
  assert.equal(shownName({ title: "io.x/y", description: "" }), "io.x/y");
});
