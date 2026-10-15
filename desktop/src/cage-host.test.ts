// Préparation de l'espace isolé avec des limactl et docker simulés : ce qui est lancé, dans quel
// ordre, et surtout quand la VM est supprimée (seulement si elle a été préparée pour d'autres dossiers).
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { cageDirs, cageEpochFile } from "./cage.ts";
import { cageState, prepareCage, type CagePaths } from "./cage-host.ts";

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function lab(opts: { lima?: boolean; vm?: "aucune" | "ici" | "ailleurs" }): { p: CagePaths; calls: () => string[] } {
  const root = mkdtempSync(join(tmpdir(), "boby-cage-host-"));
  roots.push(root);
  const bin = join(root, "bin");
  const dataRoot = join(root, "data");
  mkdirSync(bin);
  const p: CagePaths = { path: `${bin}:/usr/bin:/bin`, home: root, dataRoot, projectsRoot: `${dataRoot}/projects`, template: join(root, "t.yaml"), sandboxDir: join(root, "sandbox") };
  const vm = (dirs: string[], status: string) => JSON.stringify({ name: "boby-docker", status, config: { mounts: dirs.map((location) => ({ location })) } });
  if (opts.vm === "ici") writeFileSync(join(root, "vm.json"), vm(cageDirs(dataRoot, p.projectsRoot), "Stopped"));
  if (opts.vm === "ailleurs") writeFileSync(join(root, "vm.json"), vm(["/ailleurs/projects"], "Stopped"));
  writeFileSync(join(root, "vm-cree.json"), vm(cageDirs(dataRoot, p.projectsRoot), "Stopped"));
  const script = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$HOME/calls.log"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  if (opts.lima !== false) {
    script("limactl", [
      'case "$1" in',
      '  list) [ -f "$HOME/vm.json" ] && cat "$HOME/vm.json" || exit 1 ;;',
      '  delete) rm -f "$HOME/vm.json" ;;',
      '  create) cp "$HOME/vm-cree.json" "$HOME/vm.json" ;;',
      '  start) sed -i.bak "s/Stopped/Running/" "$HOME/vm.json"; mkdir -p "$(dirname "$EPOCH")"; : > "$EPOCH" ;;',
      "esac",
    ].join("\n").replace("$EPOCH", cageEpochFile(dataRoot)).replace("$EPOCH", cageEpochFile(dataRoot)));
  }
  script("docker", 'case "$1" in info) echo \'"/home/x.guest/.local/share/boby-docker"\' ;; esac');
  const calls = () => (existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8").trim().split("\n") : []);
  return { p, calls };
}

const verb = (c: string) => c.split(" ").slice(0, 2).join(" ");

test("sans Lima : rien n'est lancé, la préparation est refusée", async () => {
  const { p, calls } = lab({ lima: false });
  assert.equal(await cageState(p), "sans-lima");
  assert.equal(await prepareCage(p, () => {}), false);
  assert.deepEqual(calls(), []);
});

test("VM absente : créée, démarrée, image construite, jamais de suppression", async () => {
  const { p, calls } = lab({ vm: "aucune" });
  assert.equal(await prepareCage(p, () => {}), true);
  const seen = calls().map(verb);
  assert.equal(seen.includes("limactl delete"), false);
  assert.ok(seen.indexOf("limactl create") < seen.indexOf("limactl start"), seen.join(", "));
  assert.ok(seen.includes("docker build"), seen.join(", "));
  for (const d of cageDirs(p.dataRoot, p.projectsRoot)) assert.ok(existsSync(d), d);
});

test("VM préparée pour ces dossiers : ni suppression ni recréation", async () => {
  const { p, calls } = lab({ vm: "ici" });
  assert.equal(await prepareCage(p, () => {}), true);
  const seen = calls().map(verb);
  assert.equal(seen.includes("limactl delete"), false);
  assert.equal(seen.includes("limactl create"), false);
});

test("VM préparée pour d'autres dossiers (Refaire) : supprimée puis recréée, dans cet ordre", async () => {
  const { p, calls } = lab({ vm: "ailleurs" });
  assert.equal(await cageState(p), "autre-dossier");
  assert.equal(await prepareCage(p, () => {}), true);
  const all = calls();
  const seen = all.map(verb);
  assert.ok(all.includes("limactl delete --force boby-docker"), all.join("\n"));
  assert.ok(seen.indexOf("limactl delete") < seen.indexOf("limactl create"), seen.join(", "));
});
