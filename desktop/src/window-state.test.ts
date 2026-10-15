import { strict as assert } from "node:assert";
import { test } from "node:test";
import { MIN_HEIGHT, MIN_WIDTH, sanitizeWindowState, windowOptions } from "./window-state.ts";

const SCREEN = { x: 0, y: 25, width: 1512, height: 920 };

test("état abîmé : ignoré ; tailles bornées au minimum", () => {
  assert.equal(sanitizeWindowState(null), null);
  assert.equal(sanitizeWindowState({ width: "x", height: 2 }), null);
  assert.deepEqual(sanitizeWindowState({ width: 10, height: 10, x: 5, isMaximized: "oui" }), { width: MIN_WIDTH, height: MIN_HEIGHT, isMaximized: false });
});

test("position gardée si elle tombe sur un écran, oubliée sinon", () => {
  const s = { width: 1200, height: 800, x: 100, y: 60, isMaximized: false };
  assert.deepEqual(windowOptions(s, [SCREEN]), { width: 1200, height: 800, x: 100, y: 60 });
  assert.deepEqual(windowOptions({ ...s, x: 4000 }, [SCREEN]), { width: 1200, height: 800 });
  // Écran du dessus débranché : le corps dépasse encore, mais plus la barre de titre.
  assert.deepEqual(windowOptions({ ...s, y: -700 }, [SCREEN]), { width: 1200, height: 800 });
});

test("taille bornée au plus grand écran ; défaut sans état", () => {
  assert.deepEqual(windowOptions({ width: 3000, height: 2000, isMaximized: false }, [SCREEN]), { width: 1512, height: 920 });
  assert.deepEqual(windowOptions(null, [SCREEN]), { width: 1360, height: 880 });
});
