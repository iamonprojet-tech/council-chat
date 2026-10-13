// Suite LIVE — timeout dur de la cage. Le kill en vol peut rendre le transport
// Docker « causalement inconnu » et taint le runtime du process : isolée.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { runInSandbox, sandboxResultMayImport } from "../docker-sandbox.ts";
import { cageOptions, LIVE, liveFixture, type LiveFixture } from "./test_helpers/live_cage.ts";

let fx: LiveFixture | null = null;

before(() => { if (LIVE) fx = liveFixture(); });
after(() => { fx?.cleanup(); });

describe("cage Docker live — timeout dur", { skip: !LIVE }, () => {
  it("tue la cage au dépassement du timeout", async () => {
    // Propriété de sécurité : une cage tuée en vol ne rend JAMAIS un résultat
    // importable. Soit le runtime rend un résultat marqué timedOut, soit il
    // refuse fail-closed parce que le transport Docker n'est plus causal.
    let result = null;
    try {
      result = await runInSandbox(cageOptions(fx!.repo, {
        args: ["-c", "sleep 60"],
        timeoutMs: 3_000,
      }));
    } catch (error) {
      assert.match((error as Error).message, /sans preuve causale|tainted|indisponible/);
    }
    if (result) {
      assert.equal(result.timedOut, true, `${result.stdout}${result.stderr}`);
      assert.equal(sandboxResultMayImport(result), false);
    }
  });
});
