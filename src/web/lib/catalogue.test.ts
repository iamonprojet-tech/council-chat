import { strict as assert } from "node:assert";
import { test } from "node:test";

import { splitCatalogue } from "./catalogue.ts";

test("catalogue : seuls les services branchables depuis l'écran, ou déjà branchés, sont proposés", () => {
  const items = [
    { id: "slack", status: "not_installed" as const, connectable: true },
    { id: "deja-branche", status: "ready" as const },
    { id: "gmail", status: "disabled" as const },
    { id: "github", status: "not_installed" as const },
    { id: "cle-enregistree-jamais-prete", status: "pending" as const },
    { id: "annonce", status: "not_installed" as const, connectable: false },
  ];
  const { available, unavailable } = splitCatalogue(items);
  assert.deepEqual(available.map((i) => i.id), ["slack", "deja-branche"]);
  assert.deepEqual(unavailable.map((i) => i.id), ["gmail", "github", "cle-enregistree-jamais-prete", "annonce"]);
  assert.deepEqual(splitCatalogue([]), { available: [], unavailable: [] });
});
