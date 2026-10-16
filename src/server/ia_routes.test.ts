// « Ajouter une IA » côté serveur : liste, clé collée chiffrée, jamais renvoyée ni lisible en base.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "boby-ia-routes-"));
mkdirSync(join(root, "home"), { mode: 0o700 });
process.env.HOME = join(root, "home");
process.env.NODE_ENV = "test";
process.env.BOBY_DB_PATH = join(root, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(root, "data");
process.env.BOBY_LOG_DIR = join(root, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(root, "audit.jsonl");
process.env.BOBY_KEYCHAIN_FILE = join(root, "keychain.json");
process.env.BOBY_PROBE_INTERVAL_MS = "0";
delete process.env.DEEPSEEK_API_KEY;
delete process.env.OPENROUTER_API_KEY;

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession, db } = await import("./db.ts");
const { getConnector } = await import("./connectors/registry.ts");
after(() => rmSync(root, { recursive: true, force: true }));

// Assemblée à l'exécution : un littéral ressemblerait à un secret pour le détecteur.
const KEY = ["sk", "test", "0123456789abcdef"].join("-");

test("Ajouter une IA : liste protégée, clé collée chiffrée, jamais renvoyée, retirée à la demande", async () => {
  const { app } = await buildApp({ port: 0, labIsolated: true });
  const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  try {
    assert.equal((await app.inject({ method: "GET", url: "/api/ia/catalog" })).statusCode, 401);

    const list = (await app.inject({ method: "GET", url: "/api/ia/catalog", headers: { cookie } })).json() as { ias: Array<{ id: string; method: string; loginCommand?: string; keyStored?: boolean }> };
    assert.deepEqual(list.ias.map((i) => i.id), ["claude", "codex", "gemini", "opencode", "grok_api", "kimi", "deepseek_api", "glm_api"]);
    assert.equal(list.ias.find((i) => i.id === "gemini")?.loginCommand, "agy");
    assert.equal(list.ias.find((i) => i.id === "deepseek_api")?.keyStored, false);

    const deepseek = getConnector("deepseek_api")!;
    assert.equal((await deepseek.healthCheck()).ok, false);

    // Mauvaise forme, mauvaise IA : refus clair, rien d'enregistré.
    for (const key of ["", "court", "avec des espaces dans la clé", "x".repeat(401), 12]) {
      const r = await app.inject({ method: "POST", url: "/api/ia/deepseek_api/key", headers: { cookie }, payload: { key } });
      assert.equal(r.statusCode, 400, String(key));
    }
    assert.equal((await app.inject({ method: "POST", url: "/api/ia/claude/key", headers: { cookie }, payload: { key: KEY } })).statusCode, 404);

    const saved = await app.inject({ method: "POST", url: "/api/ia/deepseek_api/key", headers: { cookie }, payload: { key: KEY } });
    assert.equal(saved.statusCode, 200);
    assert.ok(!saved.body.includes(KEY));
    const after1 = await app.inject({ method: "GET", url: "/api/ia/catalog", headers: { cookie } });
    assert.ok(!after1.body.includes(KEY));
    assert.equal((after1.json() as { ias: Array<{ id: string; keyStored?: boolean }> }).ias.find((i) => i.id === "deepseek_api")?.keyStored, true);
    assert.equal((await deepseek.healthCheck()).ok, true, "la clé enregistrée est utilisée par le connecteur");

    // Chiffrée : ni la base ni le coffre fichier ne contiennent la clé en clair.
    const row = db.prepare("SELECT ciphertext_b64, iv_b64, auth_tag_b64 FROM tools_credentials WHERE service_name = 'ia:deepseek_api'").get() as Record<string, string>;
    assert.ok(row.ciphertext_b64 && !JSON.stringify(row).includes(KEY));
    assert.ok(!db.prepare("SELECT group_concat(value) AS v FROM settings").get() || !String((db.prepare("SELECT group_concat(value) AS v FROM settings").get() as { v: string | null }).v).includes(KEY));
    let vault = "";
    try { vault = readFileSync(join(root, "keychain.json"), "utf8"); } catch { /* pas de coffre fichier : rien en clair */ }
    assert.ok(!vault.includes(KEY));

    const removed = await app.inject({ method: "DELETE", url: "/api/ia/deepseek_api/key", headers: { cookie } });
    assert.deepEqual(removed.json(), { ok: true, removed: true });
    assert.equal((await deepseek.healthCheck()).ok, false);
    const { getOperationalConnectors } = await import("./connectors/registry.ts");
    assert.ok(!getOperationalConnectors().some((c) => c.id === "deepseek_api"), "sans clé, plus d'IA opérationnelle sur une preuve périmée");
  } finally {
    await app.close();
  }
});
