// Hook de chargement ESM : ré-instrumente scripts/test-all.mjs avec
// l'instrumenteur CANONIQUE du dépôt, sans toucher une seule ligne de la source.
//
// Pourquoi : c8/V8 n'émet aucune entrée `function` pour une flèche ANONYME au
// niveau module (v8-to-istanbul ne retient que `block.functionName` non vide).
// Les callbacks anonymes de test-all.mjs (handler `exit` ligne 81-83, callbacks
// `.some((allowed) => …)` lignes 187 et 190) restent donc sans région de
// fonction dans le rapport c8, et l'obligation de fonction de la gate ne peut
// pas être levée par ce rapport-là.
//
// Istanbul, lui, émet bien une entrée fnMap pour une flèche anonyme, aux mêmes
// positions EXACTES que les régions canonical (`canonicalJavaScriptRegions`
// appelle le MÊME `createCanonicalJavaScriptInstrumenter`). La couverture
// produite ici rejoint donc le rapport UI (kind `istanbul`) et satisfait
// `strictIstanbulLineHit` par `sameSpan`.
//
// Les options sont IDENTIQUES à celles de `instrumentOriginalUiSource`
// (vite.config.ts) : c'est ce qui garantit que les compteurs versés au rapport
// UI ont exactement la même forme que ceux du rendu SSR.
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createCanonicalJavaScriptInstrumenter } from "../../scripts/diff-coverage-core.mjs";

const TARGET_FILE = fileURLToPath(new URL("../../scripts/test-all.mjs", import.meta.url));
const TARGET_URL = pathToFileURL(TARGET_FILE).href;

export async function load(url, context, nextLoad) {
  if (url !== TARGET_URL) return nextLoad(url, context);
  const instrumenter = createCanonicalJavaScriptInstrumenter(TARGET_FILE, {
    coverageGlobalScopeFunc: false,
    coverageGlobalScope: "globalThis",
    preserveComments: true,
    produceSourceMap: true,
    autoWrap: true,
  });
  const source = instrumenter.instrumentSync(readFileSync(TARGET_FILE, "utf8"), TARGET_FILE);
  return { format: "module", shortCircuit: true, source };
}
