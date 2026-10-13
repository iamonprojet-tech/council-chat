// Backend par défaut (aucun BOBY_KEYCHAIN_FILE, hors production) : le coffre
// Linux vit sous $HOME/.config/council-chat/secrets.json. HOME est réécrit vers
// un dossier jetable AVANT l'import du module (les chemins sont figés au
// chargement), donc aucun coffre réel n'est jamais lu ni écrit.
// Les assertions comparent des booléens / modes / marqueurs de test.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRATCH_HOME = mkdtempSync(join(tmpdir(), "boby-keychain-home-"));
process.env.HOME = SCRATCH_HOME;
delete process.env.BOBY_KEYCHAIN_FILE;

// Import différé : FILE_BACKEND_DIR est calculé au chargement du module.
const keychain = await import(
  "./keychain.ts"
);

const DEFAULT_DIR = join(SCRATCH_HOME, ".config", "council-chat");
const DEFAULT_FILE = join(DEFAULT_DIR, "secrets.json");
const LAB_VALUE = "lab-value-not-a-real-secret";

// Le backend implicite n'est un fichier QUE sous Linux. Sur macOS, sans override,
// keychain.ts parle au vrai Keychain via /usr/bin/security : ces trois tests y
// écriraient un secret réel (et déclenchent une boîte d'autorisation). Linux-only.
const LINUX_FILE_BACKEND = process.platform === "linux"
  ? {}
  : { skip: "backend fichier implicite : Linux uniquement (ailleurs = Keychain réel)" };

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
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("sans override hors test : backend fichier implicite sous $HOME/.config", LINUX_FILE_BACKEND, () => {
  withEnv({ NODE_ENV: "development", BOBY_KEYCHAIN_FILE: undefined }, () => {
    assert.equal(keychain.keychainUsesFileBackend(), false);
    assert.equal(existsSync(DEFAULT_DIR), false);

    keychain.setSecret("lab-account", LAB_VALUE);

    assert.equal(existsSync(DEFAULT_FILE), true);
    // Le dossier est créé par writeStore avec des permissions strictes.
    assert.equal(statSync(DEFAULT_DIR).mode & 0o777, 0o700);
    assert.equal(statSync(DEFAULT_FILE).mode & 0o777, 0o600);
    assert.equal(keychain.getSecret("lab-account"), LAB_VALUE);
    assert.equal(keychain.getSecret("compte-jamais-ecrit"), null);
  });
});

test("sans override hors test : deleteSecret retire la clé du coffre implicite", LINUX_FILE_BACKEND, () => {
  withEnv({ NODE_ENV: "development", BOBY_KEYCHAIN_FILE: undefined }, () => {
    keychain.setSecret("lab-account-b", LAB_VALUE);
    assert.equal(keychain.getSecret("lab-account-b"), LAB_VALUE);

    keychain.deleteSecret("lab-account-b");

    assert.equal(keychain.getSecret("lab-account-b"), null);
    // La suppression est ciblée : les autres comptes survivent.
    assert.equal(keychain.getSecret("lab-account"), LAB_VALUE);
  });
});

test("sans override hors test : keychainAvailable vrai et service arbitraire lisible", LINUX_FILE_BACKEND, () => {
  withEnv({ NODE_ENV: "development", BOBY_KEYCHAIN_FILE: undefined }, () => {
    assert.equal(keychain.keychainAvailable(), true);
    assert.equal(keychain.getSecretFromService("lab-account", "council-chat"), LAB_VALUE);
    assert.equal(keychain.getSecretFromService("lab-account", "autre-service"), null);
  });
});

test("override actif : keychainAvailable court-circuite et clé absente vaut null", () => {
  const file = join(mkdtempSync(join(tmpdir(), "boby-keychain-avail-")), "secrets.json");
  withEnv({ NODE_ENV: "test", BOBY_KEYCHAIN_FILE: file }, () => {
    assert.equal(keychain.keychainAvailable(), true);
    assert.equal(existsSync(file), false);
    assert.equal(keychain.getSecretFromService("lab-account", "council-chat"), null);
  });
});

test("override en production : keychainAvailable et getSecretFromService refusent", () => {
  const file = join(mkdtempSync(join(tmpdir(), "boby-keychain-avail-prod-")), "secrets.json");
  withEnv({ NODE_ENV: "production", BOBY_KEYCHAIN_FILE: file }, () => {
    assert.throws(() => keychain.keychainAvailable(), /BOBY_KEYCHAIN_FILE.*production/);
    assert.throws(
      () => keychain.getSecretFromService("lab-account", "council-chat"),
      /BOBY_KEYCHAIN_FILE.*production/,
    );
    assert.throws(() => keychain.deleteSecret("lab-account"), /BOBY_KEYCHAIN_FILE.*production/);
  });
});
