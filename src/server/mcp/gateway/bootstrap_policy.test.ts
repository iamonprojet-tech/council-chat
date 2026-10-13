import "../../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { bootstrapServerPolicy, demoteBuiltinServerEntries } from "./bootstrap.ts";
import { _resetForTest, getEntry, upsertEntry } from "./tools_registry.ts";

test("bootstrap fail-closed : E2B sandbox exige approbation et preuve fournisseur", () => {
  const previous = process.env.E2B_API_KEY;
  try {
    delete process.env.E2B_API_KEY;
    const noKey = bootstrapServerPolicy("e2b_sandbox");
    assert.equal(noKey.requiresConfirm, true);
    assert.deepEqual(noKey.extraCapabilities, ["external_write", "monetary"]);
    assert.equal(noKey.initialInstallStatus, "pending");
    assert.equal(noKey.connectProvesCallable, false);
    assert.equal(noKey.shouldAttemptConnect, false);

    process.env.E2B_API_KEY = "test-only-key";
    const withKey = bootstrapServerPolicy("e2b_sandbox");
    assert.equal(withKey.shouldAttemptConnect, true);
    assert.equal(withKey.connectProvesCallable, false, "clé présente ≠ provider sondé");
  } finally {
    if (previous === undefined) delete process.env.E2B_API_KEY;
    else process.env.E2B_API_KEY = previous;
  }
});

test("bootstrap fail-closed : browser et adapters à clé ne sont jamais READY sur un hint", () => {
  for (const sid of ["browser_agent", "tavily", "perplexity", "e2b"] as const) {
    assert.equal(bootstrapServerPolicy(sid).initialInstallStatus, "pending");
  }
  assert.equal(bootstrapServerPolicy("browser_agent").connectProvesCallable, false);
  assert.equal(bootstrapServerPolicy("playwright").connectProvesCallable, false);
  assert.equal(bootstrapServerPolicy("filesystem").shouldAttemptConnect, true);
});

test("bootstrap boby_local ne sonde que sur configuration serveur explicite", () => {
  const previous = process.env.BOBY_LOCAL_VLLM_URL;
  try {
    delete process.env.BOBY_LOCAL_VLLM_URL;
    assert.equal(bootstrapServerPolicy("boby_local").shouldAttemptConnect, false);
    process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
    assert.equal(bootstrapServerPolicy("boby_local").shouldAttemptConnect, true);
    assert.equal(bootstrapServerPolicy("boby_local").connectProvesCallable, true);
  } finally {
    if (previous === undefined) delete process.env.BOBY_LOCAL_VLLM_URL;
    else process.env.BOBY_LOCAL_VLLM_URL = previous;
  }
});

test("bootstrap révoque les anciens outils live-only avant toute nouvelle sonde", () => {
  _resetForTest();
  upsertEntry({
    tool_id: "github.LIVE_ONLY",
    server_id: "github",
    description: "ancien snapshot",
    source: "builtin",
    install_status: "ready",
  });
  assert.equal(demoteBuiltinServerEntries("github"), 1);
  assert.equal(getEntry("github.LIVE_ONLY")?.install_status, "pending");
  _resetForTest();
});

test("bootstrap fail-closed : outils locaux et navigateur restent sensibles avant toute promotion", () => {
  assert.deepEqual(bootstrapServerPolicy("git"), {
    requiresConfirm: true,
    extraCapabilities: ["external_write", "irreversible"],
    initialInstallStatus: "pending",
    connectProvesCallable: false,
    shouldAttemptConnect: true,
  });
  assert.deepEqual(bootstrapServerPolicy("gh").extraCapabilities, ["external_write"]);
  assert.equal(bootstrapServerPolicy("gh").requiresConfirm, true);
  assert.deepEqual(
    bootstrapServerPolicy("npm").extraCapabilities,
    ["external_write", "irreversible"],
  );
  assert.equal(bootstrapServerPolicy("npm").requiresConfirm, true);
  assert.deepEqual(
    bootstrapServerPolicy("browser_agent").extraCapabilities,
    ["external_write", "monetary"],
  );
  assert.equal(bootstrapServerPolicy("browser_agent").requiresConfirm, true);
  assert.deepEqual(bootstrapServerPolicy("e2b").extraCapabilities, ["external_write", "monetary"]);
});
