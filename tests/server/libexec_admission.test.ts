// Admission installée sous UID simulé non privilégié et permissions Node fermées.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import coverageLib, { type CoverageMapData } from "istanbul-lib-coverage";
import { createInstrumenter } from "istanbul-lib-instrument";

const reports: CoverageMapData[] = [];
const loader = fileURLToPath(new URL("./permission-coverage-loader.mjs", import.meta.url));
after(() => {
  const globalCoverage = globalThis as typeof globalThis & { __coverage__?: CoverageMapData };
  const combined = coverageLib.createCoverageMap(globalCoverage.__coverage__ ?? {});
  for (const report of reports) combined.merge(report);
  globalCoverage.__coverage__ = combined.toJSON();
});

for (const [name, operation] of [
  ["reset-gate.mjs", "recover"],
  ["reset-gate.mjs", "quarantine-after-failure"],
  ["reset-gate.mjs", "reconcile-boot"],
  ["reset-gate.mjs", "resolve-interrupted"],
  ["reset-gate.mjs", "revoke"],
  ["boby-docker-ready.mjs", "start"],
  ["boby-docker-ready.mjs", "verify"],
  ["boby-docker-monitor-failure.mjs", ""],
]) {
  test(`admission ${name} ${operation} : refus avant toute action privilégiée`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "boby-admission-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = fileURLToPath(new URL(`../../deploy/libexec/${name}`, import.meta.url));
    const source = readFileSync(script, "utf8");
    const instrumented = createInstrumenter({ autoWrap: true, esModules: true, produceSourceMap: false })
      .instrumentSync(source, script);
    const input = join(root, "input.json");
    const reportPath = join(root, "coverage.json");
    writeFileSync(input, JSON.stringify({ url: pathToFileURL(script).href, source: instrumented, report: reportPath }));
    // L'UID simulé n'accorde aucun privilège OS. Les lectures de production,
    // les écritures hors preuve et les sous-processus restent interdits.
    const args = operation === "resolve-interrupted"
      ? [operation, `--authorization-id=${"a".repeat(32)}`, "--acknowledge-quarantine"]
      : operation ? [operation] : [];
    const bootstrap = [
      "process.getuid = () => 65534;",
      `process.argv = [process.execPath, ...${JSON.stringify([script, ...args])}];`,
      `await import(${JSON.stringify(pathToFileURL(script).href)});`,
    ].join("\n");
    const result = spawnSync(process.execPath, [
      "--permission", `--allow-fs-read=${script}`, `--allow-fs-read=${loader}`,
      `--allow-fs-read=${input}`, `--allow-fs-write=${reportPath}`,
      "--import", loader, "--input-type=module", "-e", bootstrap,
    ], {
      env: { BOBY_PERMISSION_COVERAGE_INPUT: input, NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    const failure = JSON.parse(result.stderr);
    assert.equal(failure.reason, "root_required");
    const coverage = JSON.parse(readFileSync(reportPath, "utf8")) as CoverageMapData;
    const item = coverage[script];
    assert.ok(item, "le refus doit être mesuré sur le source installé exact");
    const failFunction = Object.entries(item.fnMap).find(([, fn]) => fn.name === "fail");
    assert.ok(failFunction);
    assert.equal(item.f[failFunction[0]], 1);
    reports.push(coverage);
  });
}
