// Isolation du coffre Linux : BOBY_KEYCHAIN_FILE hors production.
// Les assertions comparent des booléens / modes — jamais une valeur secrète.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { deleteSecret, getSecret, getSecretFromService, keychainUsesFileBackend, setSecret } from "./keychain.ts";

const HARNESS = resolve(import.meta.dirname, "../../tests/e2e/harness.mjs");
const TEST_RUNNER = resolve(import.meta.dirname, "../../scripts/test-all.mjs");
const TEST_RUNNER_ENV = resolve(import.meta.dirname, "../../scripts/test-runner-env.mjs");

function restoreEnv(name: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const previous = Object.fromEntries(
    Object.keys(overrides).map((key) => [key, process.env[key]]),
  );
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) restoreEnv(key, value);
  }
}

test("BOBY_KEYCHAIN_FILE : Linux lit et écrit uniquement le fichier absolu", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-keychain-iso-"));
  const file = join(dir, "secrets.json");
  const labAccount = "lab-account";
  const labValue = "lab-value-not-a-real-secret";
  withEnv({ NODE_ENV: "test", BOBY_KEYCHAIN_FILE: file }, () => {
    assert.equal(getSecret("auth-token") !== null, false);
    setSecret(labAccount, labValue);
    const stored = getSecret(labAccount);
    assert.equal(stored === labValue, true);
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    assert.equal(Object.hasOwn(raw, "council-chat:lab-account"), true);
    assert.equal((statSync(dir).mode & 0o777) === 0o700, true);
    assert.equal((statSync(file).mode & 0o777) === 0o600, true);
    deleteSecret(labAccount);
    assert.equal(getSecret(labAccount) !== null, false);
  });
});

test("BOBY_KEYCHAIN_FILE : ne modifie pas les permissions d'un dossier parent existant", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-keychain-shared-parent-"));
  chmodSync(dir, 0o755);
  const file = join(dir, "secrets.json");
  withEnv({ NODE_ENV: "test", BOBY_KEYCHAIN_FILE: file }, () => {
    setSecret("lab-account", "lab-value-not-a-real-secret");
    assert.equal(statSync(dir).mode & 0o777, 0o755);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  });
});

test("BOBY_KEYCHAIN_FILE : getSecretFromService ne lit pas un autre coffre", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-keychain-svc-"));
  const file = join(dir, "secrets.json");
  const foreignDir = mkdtempSync(join(tmpdir(), "boby-keychain-foreign-"));
  const foreignFile = join(foreignDir, "secrets.json");
  writeFileSync(foreignFile, JSON.stringify({ "other:lab-account": "foreign-value" }), {
    mode: 0o600,
  });
  withEnv({ NODE_ENV: "development", BOBY_KEYCHAIN_FILE: file }, () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ "other:lab-account": "override-value" }), { mode: 0o600 });
    chmodSync(file, 0o600);
    const got = getSecretFromService("lab-account", "other");
    assert.equal(got === "override-value", true);
    assert.equal(got === "foreign-value", false);
  });
});

test("BOBY_KEYCHAIN_FILE : refuse en NODE_ENV=production", () => {
  const file = join(mkdtempSync(join(tmpdir(), "boby-keychain-prod-")), "secrets.json");
  withEnv({ NODE_ENV: "production", BOBY_KEYCHAIN_FILE: file }, () => {
    assert.throws(() => getSecret("lab-account"), /BOBY_KEYCHAIN_FILE.*production/);
    assert.throws(() => setSecret("lab-account", "lab-value-not-a-real-secret"), /production/);
  });
});

test("BOBY_KEYCHAIN_FILE : refuse un chemin non absolu hors production", () => {
  withEnv({ NODE_ENV: "test", BOBY_KEYCHAIN_FILE: "relative/secrets.json" }, () => {
    assert.throws(() => getSecret("lab-account"), /absolu/);
  });
});

test("BOBY_KEYCHAIN_FILE non-prod prime et les tests n'utilisent pas le Keychain réel", () => {
  const src = readFileSync(resolve(import.meta.dirname, "keychain.ts"), "utf8");
  assert.match(src, /keychainUsesFileBackend/);
  assert.match(src, /coffre réel interdit/);
  const file = join(mkdtempSync(join(tmpdir(), "boby-keychain-darwin-")), "secrets.json");
  withEnv({ NODE_ENV: "test", BOBY_KEYCHAIN_FILE: file }, () => {
    assert.equal(keychainUsesFileBackend(), true);
    setSecret("lab-account", "lab-value-not-a-real-secret");
    assert.equal(getSecret("lab-account") === "lab-value-not-a-real-secret", true);
  });
});

test("NODE_ENV=test refuse tout coffre réel sur Linux comme sur macOS", () => {
  withEnv({ NODE_ENV: "test", BOBY_KEYCHAIN_FILE: undefined }, () => {
    assert.throws(() => keychainUsesFileBackend(), /BOBY_KEYCHAIN_FILE requis/);
    assert.throws(() => getSecret("auth-token"), /coffre réel interdit/);
    assert.throws(() => setSecret("auth-token", "test-value"), /coffre réel interdit/);
  });
});

test("harness e2e : coffre scratch uniquement, jamais coffre réel ni index.ts", () => {
  const src = readFileSync(HARNESS, "utf8");
  assert.match(src, /BOBY_KEYCHAIN_FILE/);
  assert.doesNotMatch(src, /\bHOME\b/);
  assert.doesNotMatch(src, /\.\.\.\s*process\.env/);
  assert.doesNotMatch(src, /src\/server\/index\.ts/);
  assert.doesNotMatch(src, /\.config\/council-chat/);
  assert.doesNotMatch(src, /\/root/);
  assert.ok(!src.includes("readAuthToken()"), "le jeton se lit après boot depuis le coffre scratch");
  assert.match(src, /readFileSync\(\s*keychainFile/);
  assert.equal(existsSync(HARNESS), true);
  assert.equal(dirname(HARNESS).endsWith("tests/e2e"), true);
});

test("runner unitaire : environnement allowlisté et coffre scratch obligatoire", () => {
  const src = readFileSync(TEST_RUNNER, "utf8");
  const envSrc = readFileSync(TEST_RUNNER_ENV, "utf8");
  assert.match(src, /SAFE_HOST_ENV_KEYS/);
  assert.match(src, /BOBY_KEYCHAIN_FILE:\s*KEYCHAIN_PATH/);
  assert.match(src, /HOME:\s*TEST_HOME_DIR/);
  // Racine de campagne jetable ET canonique (realpath de tmpdir : macOS /var → /private/var).
  assert.match(src, /const CANONICAL_TMPDIR = realpathSync\(tmpdir\(\)\)/);
  assert.match(src, /mkdtempSync\(join\(CANONICAL_TMPDIR,\s*["']boby-test-["']\)\)/);
  assert.match(src, /const dbPath = join\(RUN_ROOT/);
  assert.doesNotMatch(src, /join\(tmpdir\(\),\s*["']boby-test-(?:logs|artifacts)["']\)/);
  assert.doesNotMatch(src, /\.\.\.process\.env/);
  assert.match(src, /safeDockerTestEnv/);
  assert.match(envSrc, /BOBY_BUILD_DOCKER_HOST/);
  for (const runtimeKey of [
    "BOBY_DOCKER_REQUIRE_DEDICATED",
    "BOBY_DOCKER_SOCKET_PATH",
    "BOBY_DOCKER_DATA_ROOT",
    "BOBY_DOCKER_EPOCH_FILE",
  ]) {
    assert.doesNotMatch(envSrc, new RegExp(`["']${runtimeKey}["']`));
  }
  for (const providerKey of ["E2B_API_KEY", "TAVILY_API_KEY", "PERPLEXITY_API_KEY", "OPENAI_API_KEY"]) {
    assert.doesNotMatch(src, new RegExp(`SAFE_HOST_ENV_KEYS[\\s\\S]*[\"']${providerKey}[\"']`));
  }
});
