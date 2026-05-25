// PR-PROJECTS v0.96 — Tests helpers projets.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-projects-helpers-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_PROJECTS_ROOT = "/tmp/boby-projects-helpers-test/projects";

const helpers = await import("./helpers.ts");

test("scaffoldProjectDirectory crée le dossier + README + gitignore", () => {
  const dir = helpers.scaffoldProjectDirectory({
    project_id: "test-helper-1",
    project_name: "Test Project",
    template_id: "web-vitrine",
  });
  assert.ok(existsSync(dir));
  assert.ok(existsSync(`${dir}/README.md`));
  assert.ok(existsSync(`${dir}/.gitignore`));
  rmSync(dir, { recursive: true, force: true });
});

test("scaffoldProjectDirectory est idempotent", () => {
  const d1 = helpers.scaffoldProjectDirectory({
    project_id: "test-helper-2",
    project_name: "X",
    template_id: "cli-node",
  });
  const d2 = helpers.scaffoldProjectDirectory({
    project_id: "test-helper-2",
    project_name: "X",
    template_id: "cli-node",
  });
  assert.equal(d1, d2);
  rmSync(d1, { recursive: true, force: true });
});

test("resolveCredsRef remplace string 'creds:service.field' → null si absent (string brute)", () => {
  const out = helpers.resolveCredsRef(
    { token: "creds:notion.api_key", other: "static" },
    "bibi",
  );
  // Comme on n'a pas stocké de creds, la valeur reste 'creds:notion.api_key'
  // (le dispatcher en aval renverra une erreur explicite, c'est voulu).
  assert.equal(out.token, "creds:notion.api_key");
  assert.equal(out.other, "static");
});

test("resolveCredsRef descend récursivement dans les objets nested", () => {
  const out = helpers.resolveCredsRef(
    {
      auth: { token: "creds:gh.token", base_url: "https://x.com" },
      flat: "v",
    },
    "bibi",
  );
  assert.equal((out.auth as { token: string }).token, "creds:gh.token");
  assert.equal((out.auth as { base_url: string }).base_url, "https://x.com");
});

test("emitProjectAuditEvent ne crash pas", () => {
  helpers.emitProjectAuditEvent("test-helper-audit", "project.launched", {
    template_id: "web-vitrine",
  });
  // Pas d'assert direct (audit_events est append-only) — on vérifie juste
  // qu'aucune exception ne remonte.
  assert.ok(true);
});

// Fix audit agy
test("scaffoldProjectDirectory refuse project_id avec ../ (path traversal)", () => {
  assert.throws(
    () =>
      helpers.scaffoldProjectDirectory({
        project_id: "../etc-passwd",
        project_name: "evil",
        template_id: "web-vitrine",
      }),
    /invalid project_id/,
  );
});

test("scaffoldProjectDirectory refuse project_id avec NUL", () => {
  assert.throws(
    () =>
      helpers.scaffoldProjectDirectory({
        project_id: "ok\0evil",
        project_name: "x",
        template_id: "web-vitrine",
      }),
    /invalid project_id/,
  );
});

test("scaffoldProjectDirectory refuse project_id avec /", () => {
  assert.throws(
    () =>
      helpers.scaffoldProjectDirectory({
        project_id: "ok/evil",
        project_name: "x",
        template_id: "web-vitrine",
      }),
    /invalid project_id/,
  );
});

test("resolveCredsRef descend dans les arrays (fix audit agy)", () => {
  const out = helpers.resolveCredsRef(
    {
      labels: ["a", "creds:gh.token"],
      nested: { tokens: ["creds:notion.api_key", "static"] },
    },
    "bibi",
  );
  const labels = out.labels as unknown[];
  assert.equal(labels[0], "a");
  // Pas de creds stocké → string brute préservée (dispatcher fail au runtime).
  assert.equal(labels[1], "creds:gh.token");
  const nested = (out.nested as Record<string, unknown>).tokens as unknown[];
  assert.equal(nested[0], "creds:notion.api_key");
  assert.equal(nested[1], "static");
});
