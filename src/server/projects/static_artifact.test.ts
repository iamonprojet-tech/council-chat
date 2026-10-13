import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, mock, test } from "node:test";
import { artifactDigest, collectStaticArtifact, staticArtifactZip, validArtifactPath, STATIC_LIMITS } from "./static_artifact.ts";

const root = mkdtempSync(join(tmpdir(), "boby-static-artifact-"));
after(() => rmSync(root, { recursive: true, force: true }));
const fixture = () => {
  const path = mkdtempSync(join(root, "site-"));
  mkdirSync(join(path, "dist"));
  writeFileSync(join(path, "dist/index.html"), "<h1>Été vérifié</h1>");
  return path;
};
const file = (path: string, text: string) => ({ path, content: Buffer.from(text), sha256: createHash("sha256").update(text).digest("hex") });

test("les chemins ambigus, relatifs, cachés ou non portables sont refusés", () => {
  for (const path of ["", "/a", "a/../b", ".env", "a\\b", "a\0b", "C:a", "a//b", "a/", "CON", "AUX.txt", "a?.js", "a.", "a ", "\uD800", "\uFFFD", "x".repeat(513)]) {
    assert.equal(validArtifactPath(path), false, JSON.stringify(path));
  }
  assert.equal(validArtifactPath("assets/été.css"), true);
});

test("ZIP lu et vérifié indépendamment par Python, UTF-8 et CRC compris", () => {
  const files = [file("index.html", "Bonjour été"), file("assets/été.css", "body{color:green}")];
  const artifact = { files, bytes: files.reduce((n, f) => n + f.content.length, 0), manifestSha256: artifactDigest(files) };
  const zip = staticArtifactZip(artifact);
  assert.deepEqual(zip, staticArtifactZip(artifact));
  const path = join(root, "independent.zip"); writeFileSync(path, zip);
  const result = spawnSync("python3", ["-c", "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.namelist()==['index.html','assets/été.css']; assert z.read('index.html').decode()=='Bonjour été'; assert z.read('assets/été.css').decode()=='body{color:green}'", path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.throws(() => staticArtifactZip({ ...artifact, bytes: 0 }), /manifeste/);
  assert.throws(() => staticArtifactZip({ ...artifact, manifestSha256: "bad" }), /manifeste/);
  const badFiles = [file("A.css", "a"), file("a.css", "b")];
  assert.throws(() => staticArtifactZip({ files: badFiles, bytes: 2, manifestSha256: artifactDigest(badFiles) }), /contenu/);
  const changed = [{ ...files[0], content: Buffer.from("contenu changé") }];
  assert.throws(() => staticArtifactZip({ files: changed, bytes: changed[0].content.length, manifestSha256: artifactDigest(changed) }), /contenu/);
});

test("le ZIP refuse les collisions de préfixes et les alias de dossiers dans les deux ordres", () => {
  const cases = [
    ["assets", "ASSETS/style.css"],
    ["assets/style.css", "ASSETS/script.js"],
    ["é/style.css", "e\u0301/script.js"],
    ["assets/icon", "assets/ICON/tiny.svg"],
    ["Σ/style.css", "ς/script.js"],
    ["straße", "STRASSE/style.css"],
  ];
  for (const paths of cases) for (const reversed of [false, true]) {
    const names = reversed ? [...paths].reverse() : paths;
    const files = [file("index.html", "index"), ...names.map((path) => file(path, "x"))];
    assert.throws(() => staticArtifactZip({ files, bytes: 7, manifestSha256: artifactDigest(files) }), /ambigus|contenu/, names.join(" ; "));
  }
  const files = [file("assets/style.css", "a"), file("assets/script.js", "b")];
  assert.doesNotThrow(() => staticArtifactZip({ files, bytes: 2, manifestSha256: artifactDigest(files) }));
});

test("la collecte est explicitement limitée à Linux", () => {
  if (process.platform !== "linux") assert.throws(() => collectStaticArtifact(root), /Linux/);
  else assert.throws(() => collectStaticArtifact(join(root, "missing")), /ENOENT/);
});

if (process.platform === "linux") {
  test("la collecte refuse un fichier et un dossier de même nom portable", () => {
    for (const names of [["assets", "ASSETS/style.css"], ["é", "e\u0301/style.css"], ["assets/a.css", "ASSETS/b.css"]]) {
      const path = fixture();
      for (const name of names) {
        const parts = name.split("/");
        if (parts.length > 1) mkdirSync(join(path, "dist", ...parts.slice(0, -1)), { recursive: true });
        writeFileSync(join(path, "dist", name), "x");
      }
      assert.throws(() => collectStaticArtifact(path), /ambigus/, names.join(" ; "));
    }
  });
  test("lecture courte ou métadonnées changées : refus et fermeture des descripteurs", () => {
    for (const mutation of ["short", "size", "mtimeMs", "ctimeMs", "nlink"] as const) {
      const path = fixture(); let observedFd = -1; let observations = 0;
      const originalStat = fs.fstatSync; const originalRead = fs.readSync;
      const stat = mock.method(fs, "fstatSync", (fd: number) => {
        const value = originalStat(fd); observedFd = fd; observations++;
        if (observations === 2 && mutation !== "short") {
          value[mutation] += 1;
        }
        return value;
      });
      const read = mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => mutation === "short" ? 0 : Reflect.apply(originalRead, fs, args));
      syncBuiltinESMExports();
      try { assert.throws(() => collectStaticArtifact(path), mutation === "short" ? /lecture incomplète/ : /fichier instable/); }
      finally { stat.mock.restore(); read.mock.restore(); syncBuiltinESMExports(); }
      assert.ok(observedFd >= 0); assert.throws(() => originalStat(observedFd), { code: "EBADF" });
    }
  });
  test("collecte la sortie fixée et atteste les octets triés, sans les fichiers source", () => {
    const path = fixture(); mkdirSync(join(path, "dist/assets"));
    writeFileSync(join(path, "dist/assets/styles.css"), "h1{color:green}");
    writeFileSync(join(path, "secret-source.txt"), "hors sortie");
    const result = collectStaticArtifact(path);
    assert.deepEqual(result.files.map((file) => file.path), ["assets/styles.css", "index.html"]);
    assert.equal(result.files[1].content.toString(), "<h1>Été vérifié</h1>");
    assert.equal(result.manifestSha256, artifactDigest(result.files));
    assert.equal(result.bytes, result.files.reduce((n, f) => n + f.content.length, 0));
  });
  test("refuse liens symboliques, liens durs, racine dist liée et FIFO", () => {
    for (const kind of ["symlink", "hardlink", "dist", "fifo"]) {
      const path = fixture();
      if (kind === "symlink") symlinkSync("../secret", join(path, "dist/leak"));
      if (kind === "hardlink") linkSync(join(path, "dist/index.html"), join(path, "dist/leak"));
      if (kind === "dist") { rmSync(join(path, "dist"), { recursive: true }); symlinkSync(root, join(path, "dist")); }
      if (kind === "fifo") assert.equal(spawnSync("mkfifo", [join(path, "dist/pipe")]).status, 0);
      assert.throws(() => collectStaticArtifact(path), /artefact|ENOTDIR/);
    }
  });
  test("refuse les noms bruts invalides avant de les rouvrir sous un nom différent", () => {
    const path = fixture();
    writeFileSync(Buffer.concat([Buffer.from(`${path}/dist/`), Buffer.from([255])]), "incorrect");
    writeFileSync(join(path, "dist/\uFFFD"), "autre fichier");
    assert.throws(() => collectStaticArtifact(path), /nom/);
  });
  test("les budgets sont imposés avant allocation du contenu", () => {
    for (const total of [false, true]) {
      const path = fixture();
      for (let i = 0; i < (total ? 3 : 1); i++) {
        const name = join(path, `dist/large-${i}`); writeFileSync(name, "");
        truncateSync(name, STATIC_LIMITS.fileBytes + (total ? 0 : 1));
      }
      assert.throws(() => collectStaticArtifact(path), /budget/);
    }
  });
  test("refuse sortie sans index, profondeur, nombre d'entrées et collisions de casse", () => {
    let path = fixture(); rmSync(join(path, "dist/index.html"));
    assert.throws(() => collectStaticArtifact(path), /index.html manquant/);
    path = fixture(); mkdirSync(join(path, "dist", ...Array(17).fill("a")), { recursive: true });
    assert.throws(() => collectStaticArtifact(path), /profondeur/);
    path = fixture(); for (let i = 0; i < STATIC_LIMITS.files; i++) writeFileSync(join(path, `dist/f${i}`), "");
    assert.throws(() => collectStaticArtifact(path), /nombre/);
    path = fixture(); writeFileSync(join(path, "dist/INDEX.html"), "autre");
    assert.throws(() => collectStaticArtifact(path), /ambigus/);
  });
}
