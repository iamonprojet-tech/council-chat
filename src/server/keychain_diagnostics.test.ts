import { strict as assert } from "node:assert";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { test } from "node:test";

test("Trousseau simulé : une erreur du sous-processus produit uniquement un code fixe", async (t) => {
  const marker = "EXERCICE-FICTIF-CAHIER";
  const prevMode = process.env.NODE_ENV;
  const prevFile = process.env.BOBY_KEYCHAIN_FILE;
  process.env.NODE_ENV = "development";
  delete process.env.BOBY_KEYCHAIN_FILE;
  t.mock.method(os, "platform", () => "darwin");
  let status = 31;
  const stderrs: string[] = [];
  t.mock.method(childProcess, "execFileSync", (_exe: string, _args: string[], opts: { stdio: unknown }) => {
    const stderr = Array.isArray(opts.stdio) ? opts.stdio[2] : opts.stdio;
    stderrs.push(String(stderr));
    throw Object.assign(new Error(marker), { status });
  });
  syncBuiltinESMExports();
  try {
    const vault = await import("./keychain.ts");
    assert.throws(() => vault.setSecret("carnet", marker), { message: "KEYCHAIN_WRITE_FAILED" });
    assert.throws(() => vault.getSecretStrict("carnet"), { message: "KEYCHAIN_READ_FAILED" });
    status = 44;
    assert.equal(vault.getSecretStrict("carnet"), null);
    assert.deepEqual(stderrs, ["ignore", "ignore", "ignore"]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (prevMode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevMode;
    if (prevFile === undefined) delete process.env.BOBY_KEYCHAIN_FILE; else process.env.BOBY_KEYCHAIN_FILE = prevFile;
  }
});
