// Spec 025 PR 3 : jetons du courtier (version, portée privée) et T-BOUND-1 (frontière d'import §4.3).
import "../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { claimBrokerCredentialCapability, getBrokerCredential, getCredentialValue, storeCredential } from "../mcp/gateway/credentials.ts";
import { brokerGithubToken } from "./secrets.ts";

const store = (value: string, scopes: string[]) =>
  storeCredential({ user_id: "instance", service_name: "broker", field_name: "github:write", value, scopes });

it("jeton d'écriture : version incrémentée à chaque remplacement, portée broker:* refusée hors du courtier", () => {
  assert.equal(brokerGithubToken("write"), null);
  const row = store("jeton-v1", ["broker:github:write"]);
  assert.deepEqual(brokerGithubToken("write"), { value: "jeton-v1", credential_id: row.id, version: 1 });
  store("jeton-v2", ["broker:github:write"]);
  assert.deepEqual(brokerGithubToken("write"), { value: "jeton-v2", credential_id: row.id, version: 2 });
  assert.equal(getCredentialValue("instance", "broker", "github:write"), null);
  assert.equal(brokerGithubToken("read"), null);
  store("jeton-v3", ["autre"]);
  assert.equal(brokerGithubToken("write"), null, "portée attendue absente");
  storeCredential({ user_id: "u1", service_name: "slack", field_name: "bot_token", value: "x", scopes: [] });
  assert.equal(getCredentialValue("u1", "slack", "bot_token"), "x");
});

it("T-BOUND-1 : capacité émise une seule fois ; aucun module hors de broker/ n'importe les modules à secrets", () => {
  assert.throws(() => claimBrokerCredentialCapability(), /déjà émise/);
  assert.throws(() => getBrokerCredential({}, "instance", "broker", "github:write", "broker:github:write"), /invalide/);
  const brokerDir = dirname(fileURLToPath(import.meta.url));
  const srcDir = resolve(brokerDir, "..", "..");
  const guarded = ["secrets.ts", "gh_runner.ts", "worker.ts", "signing.ts"].map((f) => join(brokerDir, f));
  const offenders: string[] = [];
  for (const entry of readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx|mjs)$/.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    const text = readFileSync(file, "utf8");
    if (file.startsWith(brokerDir + "/")) continue;
    if (/claimBrokerCredentialCapability/.test(text) && !file.endsWith("mcp/gateway/credentials.ts")) offenders.push(file);
    for (const [, spec] of text.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
      if (spec.startsWith(".") && guarded.includes(resolve(dirname(file), spec))) offenders.push(`${file} → ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});
