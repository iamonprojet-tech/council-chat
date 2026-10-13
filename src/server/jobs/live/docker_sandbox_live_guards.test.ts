// Suite LIVE — refus fail-closed avant toute ressource Docker.
// Chaque refus dégrade volontairement le runtime lifecycle du process : la
// suite est donc isolée dans son propre fichier.

import { strict as assert } from "node:assert";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { runInSandbox } from "../docker-sandbox.ts";
import { cageOptions, LIVE, liveFixture, type LiveFixture } from "./test_helpers/live_cage.ts";

let fx: LiveFixture | null = null;

before(() => { if (LIVE) fx = liveFixture(); });
after(() => { fx?.cleanup(); });

describe("cage Docker live — refus avant création de ressources", { skip: !LIVE }, () => {
  it("refuse une exécution déjà annulée", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => runInSandbox(cageOptions(fx!.repo, { signal: controller.signal })),
      /annulée avant|exécution déjà annulée/,
    );
  });

  it("refuse un courier scellé fourni par l'appelant", async () => {
    await assert.rejects(
      () => runInSandbox(cageOptions(fx!.repo, {
        sealedWorkspace: {
          sourceArchivePath: join(fx!.root, "faux.tar"),
          sourceArchiveSha256: "0".repeat(64),
          patchPath: join(fx!.root, "faux.patch"),
          manifestPath: join(fx!.root, "faux.json"),
          baseSha: "0".repeat(40),
        },
      })),
      /courier scellé réservé au runtime de confiance|indisponible/,
    );
  });
});
