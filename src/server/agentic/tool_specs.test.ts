// P1 v1 — Tests du builder de specs function-calling.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-toolspecs-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { sanitizeFnName, buildToolSpecs, selectReadyTools, DEFAULT_TOOL_CAP } = await import("./tool_specs.ts");
const { upsertEntry, _resetForTest } = await import("../mcp/gateway/tools_registry.ts");

describe("sanitizeFnName", () => {
  it("remplace les points par __", () => {
    assert.equal(sanitizeFnName("tavily.search"), "tavily__search");
  });
  it("remplace les caractères invalides par _ et garde tirets/chiffres", () => {
    assert.equal(sanitizeFnName("media.fal.flux-2"), "media__fal__flux-2");
    assert.equal(sanitizeFnName("weird id!@#"), "weird_id___");
  });
  it("tronque à 64 caractères", () => {
    const long = "a.".repeat(50); // 100 chars avant sanitize
    assert.ok(sanitizeFnName(long).length <= 64);
  });
});

describe("buildToolSpecs", () => {
  before(() => {
    _resetForTest();
    upsertEntry({
      tool_id: "tavily.search",
      server_id: "tavily",
      description: "Recherche web",
      install_status: "ready",
      risk_level: "low",
      capabilities: ["external_read"],
      requires_confirm: false,
    });
    upsertEntry({
      tool_id: "gh.create_pr",
      server_id: "github",
      description: "Crée une pull request",
      install_status: "ready",
      risk_level: "high",
      requires_confirm: true,
    });
    // Non-ready → doit être exclu.
    upsertEntry({
      tool_id: "pending.tool",
      server_id: "x",
      description: "pas prête",
      install_status: "pending",
    });
  });

  it("n'expose que les outils install_status=ready", () => {
    const { specs, reverseMap } = buildToolSpecs();
    const names = specs.map((s) => s.function.name);
    assert.ok(reverseMap.has("tavily__search"));
    assert.ok(reverseMap.has("gh__create_pr"));
    assert.ok(!names.includes("pending__tool"));
    assert.equal(reverseMap.get("tavily__search"), "tavily.search");
  });

  it("produit un schéma d'args générique { args: object }", () => {
    const { specs } = buildToolSpecs();
    const spec = specs.find((s) => s.function.name === "tavily__search")!;
    assert.equal(spec.type, "function");
    const params = spec.function.parameters as Record<string, unknown>;
    assert.equal(params.type, "object");
    const props = params.properties as Record<string, unknown>;
    assert.ok(props.args, "doit avoir une propriété args");
    assert.deepEqual(params.required, ["args"]);
  });

  it("enrichit la description avec server/risk/requires_confirm", () => {
    const { specs } = buildToolSpecs();
    const pr = specs.find((s) => s.function.name === "gh__create_pr")!;
    assert.match(pr.function.description, /server=github/);
    assert.match(pr.function.description, /risk=high/);
    assert.match(pr.function.description, /requires_confirm/);
  });

  it("respecte le cap", () => {
    const { specs } = buildToolSpecs(1);
    assert.equal(specs.length, 1);
  });

  it("gère les collisions de noms sanitizés (suffixe _2)", () => {
    _resetForTest();
    // Deux tool_id qui sanitizent vers le même nom : "a.b" et "a_b".
    upsertEntry({ tool_id: "a.b", server_id: "s1", description: "un", install_status: "ready" });
    upsertEntry({ tool_id: "a_b", server_id: "s2", description: "deux", install_status: "ready" });
    const { specs, reverseMap } = buildToolSpecs();
    const names = specs.map((s) => s.function.name).sort();
    // L'un garde "a__b"/"a_b", l'autre prend un suffixe → 2 noms distincts.
    assert.equal(new Set(names).size, 2, "les noms doivent être uniques");
    assert.equal(reverseMap.size, 2);
  });
});

describe("selectReadyTools", () => {
  it("retourne un tableau borné par le cap", () => {
    const tools = selectReadyTools(5);
    assert.ok(Array.isArray(tools));
    assert.ok(tools.length <= 5);
    assert.ok(DEFAULT_TOOL_CAP >= 1);
  });
});
