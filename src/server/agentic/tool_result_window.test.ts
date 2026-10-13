import { strict as assert } from "node:assert";
import { test } from "node:test";
import { renderBoundedToolResult } from "./tool_result_window.ts";

test("le plafond inclut le préambule et le marqueur, les deux extrémités restent présentes", () => {
  const result = renderBoundedToolResult("DEBUT" + "x".repeat(20000) + "FIN", 8000, "GARDE");
  assert.ok(result.startsWith("GARDE\n\nDEBUT"));
  assert.ok(result.endsWith("FIN"));
  assert.match(result, /SORTIE TRONQUÉE/);
  assert.ok(result.length <= 8000);
});

test("les textes courts, vides ou exactement à la limite restent identiques", () => {
  for (const text of ["", "ok", "x".repeat(93)]) {
    assert.equal(renderBoundedToolResult(text, 100, "GARDE"), "GARDE\n\n" + text);
  }
});

test("les coupures ne cassent pas les caractères hors du plan Unicode de base", () => {
  for (let cap = 150; cap <= 180; cap++) {
    const result = renderBoundedToolResult("🚀".repeat(1000), cap, "GARDE");
    assert.equal(Buffer.from(result, "utf8").toString("utf8"), result);
    assert.ok(result.length <= cap);
    assert.match(result, /SORTIE TRONQUÉE/);
  }
});

test("un plafond invalide ou incapable de contenir les protections est refusé", () => {
  for (const cap of [NaN, Infinity, 1.5, -1, 2, 10]) {
    assert.throws(() => renderBoundedToolResult("x".repeat(1000), cap, "GARDE"), RangeError);
  }
});
