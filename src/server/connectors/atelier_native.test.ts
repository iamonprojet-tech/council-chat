import assert from "node:assert/strict";
import { test } from "node:test";
import { atelierClaudeArgs, atelierCodexArgs, atelierEnv, checkAtelierSandbox } from "./atelier_native.ts";

test("Claude atelier : outils confinés, réseau fermé, aucun repli hors sandbox", () => {
  const args = atelierClaudeArgs("/private/tmp/atelier");
  assert.ok(args.includes("--restricted"));
  assert.ok(args.includes("--strict-mcp-config"));
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
  assert.equal(settings.sandbox.enabled, true);
  assert.equal(settings.sandbox.failIfUnavailable, true);
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  assert.equal(settings.sandbox.network.strictAllowlist, true);
  assert.deepEqual(settings.sandbox.network.allowedDomains, []);
  // Mac : le lien `/tmp` seul est lisible (l'outil Bash y note son dossier courant), jamais `/private/tmp`.
  assert.equal(settings.sandbox.filesystem.allowRead.includes("/tmp"), process.platform === "darwin");
  assert.equal(settings.sandbox.filesystem.allowRead.includes("/private/tmp"), false);
  assert.deepEqual(settings.sandbox.filesystem.allowWrite, ["/private/tmp/atelier"]);
  assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
  assert.ok(args.includes("Read,Write,Edit,Bash,Glob,Grep,WebSearch,WebFetch,Agent"));
});
test("Codex atelier : lecture limitée et aucune approbation d'évasion", () => {
  const args = atelierCodexArgs("/private/tmp/atelier");
  assert.ok(args.includes("--ignore-user-config"));
  assert.ok(args.includes('approval_policy="never"'));
  assert.ok(args.includes('default_permissions="atelier"'));
  assert.ok(args.some((a) => a.includes('\":root\"=\"deny\"')));
  assert.ok(args.includes("permissions.atelier.network.enabled=false"));
  assert.ok(args.some((a) => a.includes('":slash_tmp"="deny"')));
  assert.ok(args.some((a) => a.includes('":tmpdir"="write"')));
  assert.ok(args.includes("--ephemeral"));
  assert.ok(!args.some((a) => a.includes("dangerously")));
});
test("atelier : environnement sans clés, proxies ni variables de configuration utilisateur", () => {
  const previous = process.env.BOBY_SECRET;
  process.env.BOBY_SECRET = "sentinelle";
  process.env.CLAUDE_TEST_SECRET = "sentinelle";
  process.env.HTTPS_PROXY = "https://example.invalid";
  try {
    const env = atelierEnv("/private/tmp/atelier");
    assert.equal(env.BOBY_SECRET, undefined);
    assert.equal(env.CLAUDE_TEST_SECRET, undefined);
    assert.equal(env.HTTPS_PROXY, undefined);
    assert.equal(env.TMPDIR, "/private/tmp/atelier/tmp");
  } finally {
    if (previous === undefined) delete process.env.BOBY_SECRET; else process.env.BOBY_SECRET = previous;
    delete process.env.CLAUDE_TEST_SECRET;
    delete process.env.HTTPS_PROXY;
  }
});

test("atelier : un CLI absent ferme l'exécution avec un message utilisable", async () => {
  const { mkdtempSync, realpathSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "boby-native-test-"));
  try { await assert.rejects(checkAtelierSandbox("/aucun-cli-boby", "codex", dir), /Atelier indisponible sur ce serveur/); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R8 : Codex en lecture seule (contenu non fiable) n'a ni recherche web ; la construction normale la garde", () => {
  assert.ok(atelierCodexArgs("/private/tmp/atelier").includes('web_search="live"'));
  assert.ok(atelierCodexArgs("/private/tmp/atelier", false).includes('web_search="live"'));
  const seule = atelierCodexArgs("/private/tmp/atelier", true);
  assert.ok(seule.includes('web_search="disabled"'));
  assert.ok(!seule.includes('web_search="live"'));
});
