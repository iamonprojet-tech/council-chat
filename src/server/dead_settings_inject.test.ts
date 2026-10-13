// Réglages morts retirés : `boss_mode.auto_approve_safe` n'était lu par aucun
// code métier, et `tier2_enabled` ne gouvernait que des connecteurs Tier 2 dont
// aucun n'est enregistré ; `ollamaModel` décrivait un connecteur Ollama qui n'est
// plus enregistré. Ces tests échouent tant que l'API les expose encore.

import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-dead-settings-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
const { createAuthSession, getSetting } = await import("./db.ts");
const { isEnabled } = await import("./connectors/registry.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9994 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("boss_mode.auto_approve_safe retiré", () => {
  it("GET /api/settings n'expose plus autoApproveSafe", async () => {
    const res = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { bossMode: Record<string, unknown> };
    assert.deepEqual(Object.keys(body.bossMode).sort(), ["auditorsLimit", "chefId"]);
  });

  it("POST /api/settings/boss-mode ignore autoApproveSafe et ne l'écrit plus", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/settings/boss-mode",
      headers: { cookie },
      payload: { autoApproveSafe: true, auditorsLimit: 3 },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { bossMode: Record<string, unknown> };
    assert.deepEqual(body.bossMode, { chefId: "claude", auditorsLimit: 3 });
    assert.equal(getSetting("boss_mode.auto_approve_safe"), null);
  });
});

describe("Ollama retiré (connecteur non enregistré)", () => {
  it("GET /api/settings n'expose plus ollamaModel", async () => {
    const res = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    assert.equal("ollamaModel" in (res.json() as object), false);
  });

  it("docs/INSTALL.md ne documente plus Ollama", () => {
    const install = readFileSync(new URL("../../docs/INSTALL.md", import.meta.url), "utf8");
    assert.doesNotMatch(install, /ollama/i);
  });
});

describe("tier2_enabled retiré", () => {
  it("GET /api/settings et /api/connectors n'exposent plus tier2Enabled", async () => {
    const settings = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } });
    assert.equal("tier2Enabled" in (settings.json() as object), false);
    const connectors = await app.inject({ method: "GET", url: "/api/connectors", headers: { cookie } });
    assert.equal(connectors.statusCode, 200);
    assert.equal("tier2Enabled" in (connectors.json() as object), false);
  });

  it("POST /api/tier2 n'existe plus", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tier2",
      headers: { cookie },
      payload: { enabled: true },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(getSetting("tier2_enabled"), null);
  });

  it("un connecteur Tier 2 reste désactivé, même avec l'ancien réglage posé", () => {
    process.env.TIER2_ENABLED = "true";
    try {
      const tier2 = { id: "web-experimental", tier: 2 } as unknown as Parameters<typeof isEnabled>[0];
      assert.equal(isEnabled(tier2), false);
    } finally {
      delete process.env.TIER2_ENABLED;
    }
  });
});
