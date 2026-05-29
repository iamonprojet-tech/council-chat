// L1.1 — Tests de la map de schémas d'args curés.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

const { curatedSchemaFor, curatedToolIds } = await import("./curated_tool_schemas.ts");

describe("curated_tool_schemas", () => {
  it("retourne null pour un outil non curé", () => {
    assert.equal(curatedSchemaFor("inconnu.bidon"), null);
  });

  it("expose un JSON Schema valide pour tavily.search", () => {
    const s = curatedSchemaFor("tavily.search");
    assert.ok(s, "tavily.search doit être curé");
    assert.equal((s as Record<string, unknown>).type, "object");
    const props = (s as Record<string, unknown>).properties as Record<string, unknown>;
    assert.ok(props.query, "expose query");
    assert.deepEqual((s as Record<string, unknown>).required, ["query"]);
    // pas de wrapper générique `args`.
    assert.ok(!props.args);
  });

  it("gh.create_pr exige cwd/title/body et borne base", () => {
    const s = curatedSchemaFor("gh.create_pr") as Record<string, unknown>;
    assert.ok(s);
    assert.deepEqual(s.required, ["cwd", "title", "body"]);
    const base = (s.properties as Record<string, Record<string, unknown>>).base;
    assert.deepEqual(base.enum, ["main", "develop"]);
  });

  it("npm.test borne le script à la whitelist de l'adapter", () => {
    const s = curatedSchemaFor("npm.test") as Record<string, unknown>;
    const script = (s.properties as Record<string, Record<string, unknown>>).script;
    assert.deepEqual(script.enum, ["check", "test:workflows", "test:connectors", "test:web", "test:all"]);
  });

  it("tous les schémas curés sont des objets typés avec required[]", () => {
    for (const id of curatedToolIds()) {
      const s = curatedSchemaFor(id) as Record<string, unknown>;
      assert.equal(s.type, "object", `${id}.type`);
      assert.ok(s.properties && typeof s.properties === "object", `${id}.properties`);
      assert.ok(Array.isArray(s.required), `${id}.required`);
      assert.equal(s.additionalProperties, false, `${id}.additionalProperties`);
    }
  });

  it("contient au moins les outils LIVE high-value attendus", () => {
    const ids = new Set(curatedToolIds());
    for (const id of ["tavily.search", "gh.create_pr", "npm.test", "filesystem.read_text_file", "filesystem.write_file"]) {
      assert.ok(ids.has(id), `${id} doit être curé`);
    }
  });
});
