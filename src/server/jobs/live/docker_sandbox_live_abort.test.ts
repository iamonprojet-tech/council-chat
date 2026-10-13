// Suite LIVE — annulation coopérative en vol. Isolée pour la même raison que
// le timeout : le kill peut taint le transport Docker du process.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { runInSandbox, sandboxResultMayImport } from "../docker-sandbox.ts";
import { cageOptions, LIVE, liveFixture, type LiveFixture } from "./test_helpers/live_cage.ts";

let fx: LiveFixture | null = null;

before(() => { if (LIVE) fx = liveFixture(); });
after(() => { fx?.cleanup(); });

describe("cage Docker live — annulation en vol", { skip: !LIVE }, () => {
  it("annule la cage sur signal d'abandon", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 2_000).unref();
    // Même propriété que le timeout : annulée en vol, la cage ne rend jamais
    // un résultat importable, qu'elle rende un résultat ou refuse fail-closed.
    let result = null;
    try {
      result = await runInSandbox(cageOptions(fx!.repo, {
        args: ["-c", "sleep 60"],
        signal: controller.signal,
      }));
    } catch (error) {
      assert.match((error as Error).message, /sans preuve causale|tainted|indisponible|annul/);
    }
    if (result) assert.equal(sandboxResultMayImport(result), false);
  });
});
