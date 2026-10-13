// Frontière `authorizeToolDispatch` : les deux refus qui protègent d'un
// dispatch vers le mauvais serveur ou d'un emballement d'appels.
// Aucun adapter n'est appelé : la frontière rend son verdict avant tout effet.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-dispatch-authorization-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { authorizeToolDispatch } = await import("./dispatch.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const { _resetRateLimitForTest } = await import("../mcp/gateway/policy.ts");

function registerReadyTool(tool_id: string): void {
  upsertEntry({
    tool_id,
    server_id: "tavily",
    description: "authorization boundary",
    required_scopes: [],
    category: "search",
    capabilities: [],
    tags: [],
    source: "builtin",
    install_status: "ready",
    risk_level: "low",
    requires_confirm: false,
  });
}

function registerFilesystemWrite(): void {
  upsertEntry({
    tool_id: "filesystem.write_file",
    server_id: "filesystem",
    description: "write in isolated engine workspace",
    required_scopes: ["fs:read", "fs:write"],
    category: "dev",
    capabilities: ["credential_required", "external_write"],
    tags: [],
    source: "builtin",
    install_status: "ready",
    risk_level: "medium",
    requires_confirm: true,
  });
}

const ctx = { user_id: "bibi", conversation_id: "authorization-test" };

describe("authorizeToolDispatch", () => {
  it("refuse un serveur attendu différent de celui du registry", () => {
    registerReadyTool("tavily.server-mismatch");
    const aligned = authorizeToolDispatch("tavily.server-mismatch", {}, ctx, "tavily");
    assert.equal(aligned.ok, true);

    const mismatched = authorizeToolDispatch("tavily.server-mismatch", {}, ctx, "perplexity");
    assert.equal(mismatched.ok, false);
    assert.equal(mismatched.ok === false && mismatched.result.error, "registry server mismatch");
    assert.equal(mismatched.ok === false && mismatched.result.terminal, true);
  });

  it("refuse au-delà du quota d'appels par minute", () => {
    registerReadyTool("tavily.rate-limit");
    _resetRateLimitForTest();
    try {
      for (let call = 1; call <= 60; call += 1) {
        const verdict = authorizeToolDispatch("tavily.rate-limit", {}, ctx, "tavily");
        assert.equal(verdict.ok, true, `appel ${call} refusé avant le quota`);
      }
      const refused = authorizeToolDispatch("tavily.rate-limit", {}, ctx, "tavily");
      assert.equal(refused.ok, false);
      assert.equal(refused.ok === false && refused.result.error, "rate limit exceeded");
      assert.equal(refused.ok === false && refused.result.terminal, true);

      // Le quota est par (utilisateur, outil) : un autre outil reste ouvert.
      registerReadyTool("tavily.rate-limit-other");
      const other = authorizeToolDispatch("tavily.rate-limit-other", {}, ctx, "tavily");
      assert.equal(other.ok, true);
    } finally {
      _resetRateLimitForTest();
    }
  });

  it("autorise seulement l'écriture filesystem du clone engine explicitement dispensée", () => {
    registerFilesystemWrite();
    _resetRateLimitForTest();
    try {
      const engineCtx = {
        user_id: "bibi",
        conversation_id: "engine:mission-write-1",
        mission_id: "mission-write-1",
        engine_workspace_confirmation_exempt_tools: new Set(["filesystem.write_file"]),
      };
      assert.equal(
        authorizeToolDispatch("filesystem.write_file", { path: "/clone/a.txt" }, engineCtx, "filesystem").ok,
        true,
      );

      const legacyIdentity = { ...engineCtx, mission_id: undefined };
      const legacyRefused = authorizeToolDispatch(
        "filesystem.write_file",
        { path: "/clone/a.txt" },
        legacyIdentity,
        "filesystem",
      );
      assert.equal(legacyRefused.ok, false);

      const wrongConversation = {
        ...engineCtx,
        conversation_id: "chat:mission-write-1",
      };
      const refused = authorizeToolDispatch(
        "filesystem.write_file",
        { path: "/clone/a.txt" },
        wrongConversation,
        "filesystem",
      );
      assert.equal(refused.ok, false);
      assert.equal(
        refused.ok === false && refused.result.error,
        "confirmation humaine courante requise ou preuve invalide",
      );
    } finally {
      _resetRateLimitForTest();
    }
  });
});
