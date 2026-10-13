import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import coverageLib, { type CoverageMapData } from "istanbul-lib-coverage";
import { createInstrumenter } from "istanbul-lib-instrument";

let input: string | undefined;
let reportRoot: string | undefined;

after(() => {
  if (!reportRoot) return;
  try {
    const globalCoverage = globalThis as typeof globalThis & { __coverage__?: CoverageMapData };
    const combined = coverageLib.createCoverageMap(globalCoverage.__coverage__ ?? {});
    const reports = readdirSync(reportRoot).filter((name) => /^\d+\.json$/.test(name));
    assert.ok(reports.length > 0, "rapports des helpers enfants obligatoires");
    for (const name of reports) combined.merge(JSON.parse(readFileSync(join(reportRoot, name), "utf8")));
    assert.ok(combined.files().some((name) => name.includes("/deploy/libexec/")), "couverture des helpers absente");
    globalCoverage.__coverage__ = combined.toJSON();
  } finally { rmSync(reportRoot, { recursive: true, force: true }); }
});

/** Complément Istanbul pour les constructions que V8 ne distingue pas. */
export function libexecCoverageEnv<T extends NodeJS.ProcessEnv>(env: T): T {
  if (!process.env.BOBY_ISTANBUL_CHILD_REPORT) return env;
  if (!input) {
    const root = mkdtempSync(join(tmpdir(), "boby-libexec-coverage-"));
    reportRoot = root;
    input = join(root, "input.json");
    const sources: Record<string, string> = {};
    const instrumenter = createInstrumenter({ esModules: true, produceSourceMap: false });
    for (const name of ["boby-docker-monitor.mjs", "boby-docker-monitor-failure.mjs", "boby-docker-ready.mjs", "reset-gate.mjs"]) {
      const url = new URL(`../../deploy/libexec/${name}`, import.meta.url);
      sources[url.href] = instrumenter.instrumentSync(readFileSync(url, "utf8"), fileURLToPath(url));
    }
    writeFileSync(input, JSON.stringify({ sources, reports: root }), { mode: 0o600 });
  }
  return {
    ...env,
    NODE_OPTIONS: `--import=${new URL("./libexec-coverage-loader.mjs", import.meta.url).href}`,
    BOBY_LIBEXEC_COVERAGE_INPUT: input,
  };
}
