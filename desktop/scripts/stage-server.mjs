// Prépare ce que l'app embarque pour « boby sur ce Mac » (Contents/Resources) :
//   build/server : le serveur boby tel quel (sources TypeScript, interface compilée,
//                  dépendances de production) — un fichier unique casserait les lectures
//                  relatives au source, voir README ;
//   build/node   : Node officiel universel (arm64 + x64), sommes SHA-256 vérifiées.
// Usage : node scripts/stage-server.mjs (depuis desktop/, après le build web à la racine).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NODE_VERSION = "v24.21.0"; // LTS publiée le 7 sept. 2026, même Node que celui d'Electron 44.5.1
const DESKTOP = join(import.meta.dirname, "..");
const REPO = join(DESKTOP, "..");
const OUT = join(DESKTOP, "build");
const SERVER = join(OUT, "server");
const NODE_DIR = join(OUT, "node");

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });

function stageServer() {
  if (!existsSync(join(REPO, "dist", "web", "index.html"))) {
    throw new Error("dist/web absent : lancer d'abord le build web à la racine (vite build)");
  }
  rmSync(SERVER, { recursive: true, force: true });
  mkdirSync(SERVER, { recursive: true });
  const skipTests = (src) => !/\.test\.(ts|mjs)$/.test(src) && !src.includes("/test_helpers/");
  // Tout src/ : le serveur importe aussi du code partagé de src/web/lib (prix, etc.).
  cpSync(join(REPO, "src"), join(SERVER, "src"), { recursive: true, filter: skipTests });
  for (const dir of ["docs", "security", "deploy", "classroom/scripts", "classroom/configs"]) {
    cpSync(join(REPO, dir), join(SERVER, dir), { recursive: true });
  }
  cpSync(join(REPO, "dist", "web"), join(SERVER, "dist", "web"), { recursive: true });
  // Lus par le serveur depuis son répertoire courant (constitution et règles des prompts, contexte boby).
  for (const f of ["package.json", "package-lock.json", "constitution.md", "AGENTS.md", "BOBY_AGENT_CONTEXT.md"]) {
    cpSync(join(REPO, f), join(SERVER, f));
  }
  // Sans scripts d'installation : node-pty fournit ses binaires préconstruits (N-API, arm64 et x64).
  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: SERVER });
  const prebuilds = join(SERVER, "node_modules", "node-pty", "prebuilds");
  for (const arch of readdirSync(prebuilds)) {
    if (!arch.startsWith("darwin-")) rmSync(join(prebuilds, arch), { recursive: true, force: true });
    // Non exécutable, node-pty échoue en « posix_spawnp failed ».
    else chmodSync(join(prebuilds, arch, "spawn-helper"), 0o755);
  }
}

async function download(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function stageNode() {
  rmSync(NODE_DIR, { recursive: true, force: true });
  mkdirSync(join(NODE_DIR, "bin"), { recursive: true });
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString("utf8");
  const tmp = join(OUT, "node-tmp");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const bins = [];
  for (const arch of ["arm64", "x64"]) {
    const name = `node-${NODE_VERSION}-darwin-${arch}.tar.gz`;
    const tgz = await download(`${base}/${name}`);
    const expected = sums.split("\n").find((l) => l.endsWith(`  ${name}`))?.split(" ")[0];
    const actual = createHash("sha256").update(tgz).digest("hex");
    if (!expected || expected !== actual) throw new Error(`somme SHA-256 de ${name} invalide`);
    writeFileSync(join(tmp, name), tgz);
    run("tar", ["-xzf", name, `node-${NODE_VERSION}-darwin-${arch}/bin/node`, `node-${NODE_VERSION}-darwin-${arch}/LICENSE`], { cwd: tmp });
    bins.push(join(tmp, `node-${NODE_VERSION}-darwin-${arch}`, "bin", "node"));
  }
  run("lipo", ["-create", ...bins, "-output", join(NODE_DIR, "bin", "node")]);
  cpSync(join(tmp, `node-${NODE_VERSION}-darwin-arm64`, "LICENSE"), join(NODE_DIR, "LICENSE"));
  rmSync(tmp, { recursive: true, force: true });
  console.log(`node ${NODE_VERSION} universel :`, execFileSync("lipo", ["-archs", join(NODE_DIR, "bin", "node")], { encoding: "utf8" }).trim());
}

stageServer();
await stageNode();
console.log("prêt :", OUT);
