import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectZip, readProject, restoreProject, saveProject, writeProject } from "./conversation_project.ts";

test("projet d'une discussion : gardé d'un tour à l'autre, liens et outillage ignorés, archive", () => {
  const conv = "conv-projet-0001";
  const tour1 = mkdtempSync(join(tmpdir(), "atelier-"));
  mkdirSync(join(tour1, "projet", "css"), { recursive: true });
  mkdirSync(join(tour1, "projet", "node_modules", "x"), { recursive: true });
  writeFileSync(join(tour1, "projet", "index.html"), "<h1>v1</h1>");
  writeFileSync(join(tour1, "projet", "css", "site.css"), "h1{color:red}");
  writeFileSync(join(tour1, "projet", "node_modules", "x", "i.js"), "x");
  writeFileSync(join(tour1, "projet", ".env"), "SECRET=1");
  symlinkSync("/etc/hosts", join(tour1, "projet", "hosts"));
  assert.deepEqual(saveProject(conv, tour1), { files: 2, page: true, changed: true });
  assert.deepEqual([...readProject(conv).keys()], ["css/site.css", "index.html"], "ni lien, ni fichier caché, ni node_modules");
  assert.equal(saveProject(conv, tour1).changed, false, "rien n'a bougé : pas signalé");
  // Tour suivant : atelier neuf, le projet y revient, l'IA le modifie.
  const tour2 = mkdtempSync(join(tmpdir(), "atelier-"));
  restoreProject(conv, tour2);
  assert.equal(readFileSync(join(tour2, "projet", "css", "site.css"), "utf8"), "h1{color:red}");
  writeFileSync(join(tour2, "projet", "index.html"), "<h1>v2</h1>");
  assert.deepEqual(saveProject(conv, tour2), { files: 2, page: true, changed: true });
  assert.equal(readProject(conv).get("index.html")?.toString(), "<h1>v2</h1>");
  const zip = projectZip(conv)!;
  assert.equal(zip.subarray(0, 2).toString(), "PK");
  assert.ok(zip.includes("css/site.css"));
  assert.equal(projectZip("conv-vide-000001"), null);
  assert.throws(() => readProject("../ailleurs"), /refusée/);
});

test("writeProject remplace tout le projet gardé, sans reste de l'ancien", () => {
  const conv = "conv-projet-0002";
  writeProject(conv, new Map([["index.html", Buffer.from("a")], ["css/s.css", Buffer.from("b")]]));
  writeProject(conv, new Map([["index.html", Buffer.from("c")]]));
  assert.deepEqual([...readProject(conv)].map(([p, d]) => [p, d.toString()]), [["index.html", "c"]]);
  assert.throws(() => writeProject("../ailleurs", new Map()), /refusée/);
});
