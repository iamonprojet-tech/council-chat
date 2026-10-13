// Chargement SSR réel des modules UI modifiés et de leurs dépendances.
//
// Le rendu tourne dans un PROCESS DÉDIÉ (tests/server/ui_ssr_render.mjs), avec
// l'instrumentation Vite ACTIVE : sa couverture est alors attribuée à la source
// d'origine, aux mêmes positions que la couverture navigateur, et rejoint le
// rapport UI par la même fusion que le harnais e2e.
//
// Sa carte V8 reste approximative : Vite sert une source transformée sous la
// même URL que Node. Elle est isolée des relevés natifs afin de ne pas polluer
// leur attribution. Le rendu contribue par sa couverture Istanbul remappée.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const RENDERER = fileURLToPath(new URL("./ui_ssr_render.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));

// La config Vite n'accepte, sous couverture, qu'un `web-dist` de laboratoire
// jetable privé. Le rendu SSR n'y écrit rien, mais la garde reste satisfaite.
const DISCARDED_LAB = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), "boby-e2e-")));
const DISCARDED_WEB_DIST = join(DISCARDED_LAB, "web-dist");
mkdirSync(DISCARDED_WEB_DIST, { mode: 0o700 });
chmodSync(DISCARDED_WEB_DIST, 0o700);

after(() => {
  rmSync(DISCARDED_LAB, { recursive: true, force: true });
});

/**
 * Env du rendu : couverture V8 détournée pour ne pas polluer la fusion c8, et
 * instrumentation Vite activée pour que la couverture du rendu soit attribuée
 * à la source d'origine (elle rejoint alors le rapport UI).
 */
function rendererEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_V8_COVERAGE: join(DISCARDED_LAB, "ssr-v8"),
    VITE_COVERAGE: "true",
    // La config Vite exige une sortie jetable explicite dès que la couverture
    // est activée. Le rendu SSR n'écrit rien, mais la garde reste satisfaite.
    BOBY_E2E_WEB_DIST: DISCARDED_WEB_DIST,
  };
}

test("Vite SSR charge les modules UI modifiés et leurs dépendances réelles", () => {
  const reportPath = join(DISCARDED_LAB, "ssr-render.json");
  const result = spawnSync(process.execPath, [RENDERER, reportPath], {
    cwd: REPO,
    encoding: "utf8",
    env: rendererEnv(),
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `rendu SSR échoué: ${result.stderr}`);
  const childPrefix = `coverage-${result.pid}-`;
  assert.ok(readdirSync(join(DISCARDED_LAB, "ssr-v8")).some((file) => file.startsWith(childPrefix)),
    "la carte transformée du processus SSR doit rester dans son répertoire isolé");
  if (process.env.NODE_V8_COVERAGE) {
    assert.equal(readdirSync(process.env.NODE_V8_COVERAGE).some((file) => file.startsWith(childPrefix)), false,
      "le rendu SSR ne doit pas écrire dans les relevés V8 natifs");
  }
  const payload = JSON.parse(readFileSync(reportPath, "utf8")) as {
    exportCounts: Record<string, number>;
    modulePaths: string[];
    renders: Record<string, string>;
    coveredFiles: number;
  };

  assert.ok(payload.modulePaths.length >= 19, "la liste des modules SSR ne doit pas rétrécir");
  for (const modulePath of payload.modulePaths) {
    assert.ok(payload.exportCounts[modulePath] > 0, modulePath);
  }

  assert.match(payload.renders.toolResults, /Résultats conservés/);
  assert.match(payload.renders.toolResults, /Chargement des références/);
  assert.match(payload.renders.devStudioPanel, /Studio de mission/);
  assert.match(payload.renders.connectorsAdmin, /Chargement des connecteurs/);
  assert.match(payload.renders.mcpPanel, /mcp-panel/);
  assert.equal(payload.renders.dialogClosed, "");
  assert.match(payload.renders.dialogOpen, /Dialogue SSR/);
  // Spec 006 — question UNTRUSTED rendue en texte brut : le balisage est échappé,
  // les options deviennent des boutons, le champ libre est borné.
  assert.match(payload.renders.questionCard, /Quel ton &lt;b&gt;pour&lt;\/b&gt; la landing \?/);
  assert.doesNotMatch(payload.renders.questionCard, /<b>pour<\/b>/);
  assert.match(payload.renders.questionCard, /<button type="button" class="btn btn--xs">sobre<\/button>/);
  assert.match(payload.renders.questionCard, />punchy<\/button>/);
  assert.match(payload.renders.questionCard, /maxLength="2000"|maxlength="2000"/i);
  assert.match(payload.renders.questionCard, /posée il y a 45 min/);
  assert.match(payload.renders.questionCard, /role="alert"[^>]*>réponse refusée \(SSR\)/);
  assert.equal(payload.renders.questionBannerEmpty, "", "aucune question chargée côté SSR : rien n'est rendu");
  assert.match(payload.renders.askHumanSettings, /outil ask_human|poser une question/);

  // Le rendu est instrumenté : sans cela sa couverture serait perdue, ou pire,
  // remappée depuis le module transformé.
  if (process.env.BOBY_E2E_COVERAGE_FILE) {
    assert.ok(payload.coveredFiles > 0, "le rendu SSR doit produire une couverture attribuée");
  }
});

test("le rendu SSR est instrumenté sur la source d'origine", () => {
  // Contre-épreuve : sans VITE_COVERAGE, le rendu n'émettrait aucune couverture
  // attribuée et seule sa carte V8 approximative subsisterait.
  assert.equal(rendererEnv().VITE_COVERAGE, "true");
  assert.equal(rendererEnv().BOBY_E2E_WEB_DIST, DISCARDED_WEB_DIST);
});
