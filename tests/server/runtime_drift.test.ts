import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import childProcess from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import coverageLib, { type CoverageMapData } from "istanbul-lib-coverage";
import { createInstrumenter } from "istanbul-lib-instrument";
import { checkRuntimeDrift } from "../../scripts/check-runtime-drift.mjs";

const childCoverage: CoverageMapData[] = [];
after(() => {
  const globalCoverage = globalThis as typeof globalThis & { __coverage__?: CoverageMapData };
  const combined = coverageLib.createCoverageMap(globalCoverage.__coverage__ ?? {});
  for (const report of childCoverage) combined.merge(report);
  globalCoverage.__coverage__ = combined.toJSON();
});

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "boby-drift-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runtime = join(root, "runtime");
  const repo = join(root, "repo");
  mkdirSync(runtime);
  mkdirSync(repo);
  const source = join(repo, "boby.service");
  const installed = join(runtime, "boby.service");
  writeFileSync(source, "service\n");
  const options = {
    repo, racines: [runtime], attendus: new Map(),
    appariements: [[installed, "boby.service"]],
  };
  return { root, runtime, repo, source, installed, options };
}

test("runtime drift : deux fichiers réguliers identiques sont conformes", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const r = checkRuntimeDrift(f.options);
  assert.equal(r.ecarts, 0);
  assert.equal(r.nonVerifiables, 0);
});

test("runtime drift : un lien installé n'est pas conforme même si sa cible a les mêmes octets", (t) => {
  const f = fixture(t);
  symlinkSync(f.source, f.installed);
  const r = checkRuntimeDrift(f.options);
  assert.ok(r.ecarts > 0);
  assert.ok(r.lignes.some((line) => line.includes("LIEN_SYMBOLIQUE")));
});

test("runtime drift : lien inattendu, cassé ou pointant vers un dossier est signalé", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  symlinkSync(f.source, join(f.runtime, "boby-alias.service"));
  symlinkSync(join(f.root, "absent"), join(f.runtime, "boby-broken.service"));
  symlinkSync(f.repo, join(f.runtime, "boby-alias.service.d"));
  const r = checkRuntimeDrift(f.options);
  assert.equal(r.ecarts, 3);
  assert.equal(r.lignes.filter((line) => line.includes("LIEN_SYMBOLIQUE")).length, 3);
});

test("runtime drift : un lien dans un drop-in ne provoque ni omission ni crash", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const dropin = join(f.runtime, "boby.service.d");
  mkdirSync(dropin);
  symlinkSync(join(f.root, "absent"), join(dropin, "extra.conf"));
  const r = checkRuntimeDrift(f.options);
  assert.equal(r.ecarts, 1);
  assert.ok(r.lignes.some((line) => line.includes("LIEN_SYMBOLIQUE")));
});

test("runtime drift : source versionnée symbolique refusée", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const alias = join(f.repo, "alias");
  symlinkSync(f.source, alias);
  const r = checkRuntimeDrift({ ...f.options, appariements: [[f.installed, "alias"]] });
  assert.ok(r.ecarts > 0);
});

test("runtime drift : illisible n'est pas conforme", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const r = checkRuntimeDrift({
    ...f.options, readHash: () => ({ erreur: "EACCES", nonVerifiable: true }),
  });
  assert.ok(r.nonVerifiables > 0);
});

test("runtime drift : lecture privilégiée simulée, aucune conformité si elle est refusée", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  chmodSync(f.installed, 0);
  let accepted = true;
  let calls = 0;
  const sudo = mock.method(childProcess, "spawnSync", (command: string, args: string[]) => {
    assert.equal(command, "sudo");
    assert.deepEqual(args, ["-n", "cat", f.installed]);
    calls += 1;
    return { pid: 0, status: accepted ? 0 : 1, signal: null,
      output: [null, Buffer.from("service\n"), Buffer.alloc(0)],
      stdout: accepted ? Buffer.from("service\n") : Buffer.alloc(0), stderr: Buffer.alloc(0) };
  });
  syncBuiltinESMExports();
  try {
    const readable = checkRuntimeDrift(f.options);
    assert.equal(readable.ecarts, 0);
    assert.equal(readable.nonVerifiables, 0);
    accepted = false;
    const refused = checkRuntimeDrift(f.options);
    assert.equal(refused.ecarts, 0);
    assert.equal(refused.nonVerifiables, 1);
    assert.ok(refused.lignes.some((line) => line.startsWith("NON_VÉRIFIABLE(root)")));
    assert.equal(calls, 2);
  } finally {
    sudo.mock.restore(); syncBuiltinESMExports(); chmodSync(f.installed, 0o600);
  }
  assert.equal(readFileSync(f.installed, "utf8"), "service\n");
});

test("runtime drift : une erreur sans code système reste une vérification manquante", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const originalRead = fs.readFileSync;
  const readFault = mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === f.installed) throw new Error("fixture read failure");
    return originalRead(...args);
  });
  syncBuiltinESMExports();
  try {
    const result = checkRuntimeDrift(f.options);
    assert.equal(result.ecarts, 1);
    assert.ok(result.lignes.some((line) => line.startsWith("ILLISIBLE(Error: fixture read failure)")));
  } finally { readFault.mock.restore(); syncBuiltinESMExports(); }

  const lstat = fs.lstatSync;
  const statFault = mock.method(fs, "lstatSync", (...args: Parameters<typeof fs.lstatSync>) => {
    if (args[0] === f.installed) throw new Error("fixture metadata failure");
    return lstat(...args);
  });
  syncBuiltinESMExports();
  try {
    const result = checkRuntimeDrift(f.options);
    assert.equal(result.nonVerifiables, 1);
    assert.ok(result.lignes.some((line) => line.startsWith("NON_VÉRIFIABLE(erreur)")));
  } finally { statFault.mock.restore(); syncBuiltinESMExports(); }

  const readdir = fs.readdirSync;
  const inventoryFault = mock.method(fs, "readdirSync", (...args: Parameters<typeof fs.readdirSync>) => {
    if (args[0] === f.runtime) throw new Error("fixture inventory failure");
    return readdir(...args);
  });
  syncBuiltinESMExports();
  try {
    const result = checkRuntimeDrift(f.options);
    assert.equal(result.nonVerifiables, 1);
    assert.ok(result.lignes.some((line) => line.startsWith("NON_VÉRIFIABLE(erreur)")));
  } finally { inventoryFault.mock.restore(); syncBuiltinESMExports(); }
});

test("runtime drift : exception de contenu n'autorise pas un lien", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const alias = join(f.runtime, "boby-exception.service");
  symlinkSync(f.source, alias);
  const r = checkRuntimeDrift({ ...f.options, attendus: new Map([[alias, "écart documenté"]]) });
  assert.equal(r.ecarts, 1);
});

test("runtime drift : racine manquante reste non vérifiable", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const r = checkRuntimeDrift({ ...f.options, racines: [join(f.root, "absent")] });
  assert.equal(r.nonVerifiables, 1);
});

test("runtime drift : fichier non versionné dans libexec sans préfixe boby détecté", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const libexec = join(f.root, "libexec", "boby");
  mkdirSync(libexec, { recursive: true });
  writeFileSync(join(libexec, "extra.mjs"), "// unexpected\n");
  const r = checkRuntimeDrift({ ...f.options, racines: [libexec] });
  assert.equal(r.ecarts, 1);
});

test("runtime drift : contenu différent et erreur de lecture comptent comme écarts", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "autre service\n");
  const changed = checkRuntimeDrift(f.options);
  assert.equal(changed.ecarts, 1);
  assert.equal(changed.nonVerifiables, 0);
  assert.ok(changed.lignes.some((line) => line.startsWith("DIVERGENT")));
  const unreadable = checkRuntimeDrift({ ...f.options, readHash: () => ({ erreur: "EIO" }) });
  assert.equal(unreadable.ecarts, 1);
  assert.equal(unreadable.nonVerifiables, 0);
  assert.ok(unreadable.lignes.some((line) => line.startsWith("ILLISIBLE(EIO)")));
});

test("runtime drift : un type de fichier inattendu n'est jamais conforme", (t) => {
  const f = fixture(t);
  mkdirSync(f.installed);
  const directory = checkRuntimeDrift(f.options);
  assert.equal(directory.ecarts, 1);
  assert.ok(directory.lignes.some((line) => line.startsWith("TYPE_INATTENDU")));
  rmSync(f.installed, { recursive: true });
  writeFileSync(f.installed, "service\n");
  const rootFile = checkRuntimeDrift({ ...f.options, racines: [f.installed] });
  assert.equal(rootFile.ecarts, 1);
  assert.ok(rootFile.lignes.some((line) => line.startsWith("TYPE_INATTENDU")));
});

test("runtime drift : inventaire inaccessible reste non vérifiable et la fixture est restaurée", (t) => {
  const f = fixture(t);
  writeFileSync(f.installed, "service\n");
  const inaccessible = join(f.root, "inventory");
  mkdirSync(inaccessible, { mode: 0o700 });
  chmodSync(inaccessible, 0);
  try {
    const result = checkRuntimeDrift({ ...f.options, racines: [inaccessible] });
    assert.equal(result.nonVerifiables, 1);
    assert.ok(result.lignes.some((line) => line.startsWith("NON_VÉRIFIABLE(EACCES)")));
  } finally { chmodSync(inaccessible, 0o700); }
});

test("runtime drift : CLI direct ou via alias contrôle et échoue si la lecture est interdite", (t) => {
  const f = fixture(t);
  const script = fileURLToPath(new URL("../../scripts/check-runtime-drift.mjs", import.meta.url));
  const alias = join(f.root, "audit.mjs");
  symlinkSync(script, alias);
  const loader = fileURLToPath(new URL("./permission-coverage-loader.mjs", import.meta.url));
  const source = readFileSync(script, "utf8");
  const instrumented = createInstrumenter({ esModules: true, produceSourceMap: false })
    .instrumentSync(source, script);
  for (const [index, entry] of [script, alias].entries()) {
    const report = join(f.root, `coverage-${index}.json`);
    const input = join(f.root, `coverage-input-${index}.json`);
    writeFileSync(input, JSON.stringify({ url: pathToFileURL(script).href, source: instrumented, report }));
    // Le processus de test ne peut lire ni /etc ni les helpers installés, et
    // ne peut pas lancer sudo. Il doit constater cette limite et échouer.
    const r = spawnSync(process.execPath, [
      "--permission", `--allow-fs-read=${dirname(script)}`,
      `--allow-fs-read=${f.root}`, `--allow-fs-read=${loader}`,
      `--allow-fs-write=${report}`, "--import", loader, entry,
    ], {
      encoding: "utf8",
      env: { BOBY_PERMISSION_COVERAGE_INPUT: input },
      timeout: 10_000,
    });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /NON_VÉRIFIABLE/);
    assert.match(r.stdout, /non vérifiables/);
    const measured = JSON.parse(readFileSync(report, "utf8")) as CoverageMapData;
    const item = measured[script];
    assert.ok(item, "le CLI sous --permission doit fournir sa couverture instrumentée");
    const conclusionLine = source.split("\n").findIndex((line) => line.includes('console.log(`écarts assumés')) + 1;
    const statement = Object.entries(item.statementMap).find(([, location]) => location.start.line === conclusionLine);
    assert.ok(statement, "la conclusion effectivement affichée doit être instrumentée");
    assert.ok(item.s[statement[0]] > 0, "un test vert ne remplace pas la preuve de collecte");
    childCoverage.push(measured);
  }
});
