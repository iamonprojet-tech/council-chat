// Invariant de démarrage : en production, l'enveloppe de confinement des racines
// de l'executor doit exister. Sans elle, `executor_allowed_roots` — modifiable à
// chaud par `POST /api/settings/allowed-root` — peut désigner n'importe quel
// dossier de la machine, et la garantie qu'on croit avoir n'existe pas.
//
// Vérifié sur le VRAI bootstrap (`node src/server/index.ts`), pas sur une
// fonction extraite : un invariant qui n'est pas éprouvé là où il s'exécute est
// une intention, pas une garantie. Harnais repris d'index_boot_fatal.test.ts.

import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ENTRY = resolve(import.meta.dirname, "index.ts");
const scratch: string[] = [];
process.on("exit", () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface Sortie {
  code: number | null;
  stdout: string;
  stderr: string;
}

function bootJusquaSortie(env: Record<string, string>, delaiMs = 60_000): Promise<Sortie> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd: process.cwd(), env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`le bootstrap n'est pas mort seul\n${stdout}\n${stderr}`));
    }, delaiMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => { stdout += c; });
    child.stderr.on("data", (c: string) => { stderr += c; });
    child.on("error", (e) => { clearTimeout(timer); rejectPromise(e); });
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
  });
}

function envDeBoot(confinement?: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "boby-confinement-boot-"));
  scratch.push(dir);
  for (const nom of ["home", "logs", "workflows", "media"]) {
    mkdirSync(join(dir, nom), { recursive: true, mode: 0o700 });
  }
  const env: Record<string, string> = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: join(dir, "home"),
    NODE_ENV: "production",
    NO_COLOR: "1",
    NODE_NO_WARNINGS: "1",
    COUNCIL_PORT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    XDG_CONFIG_HOME: join(dir, "home", ".config"),
    BOBY_KEYCHAIN_FILE: join(dir, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-test-only-master-key-never-use-prod-0001",
    BOBY_DB_PATH: join(dir, "council.sqlite"),
      BOBY_DATA_ROOT: dir,
    BOBY_LOG_DIR: join(dir, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(dir, "audit.jsonl"),
    BOBY_WORKFLOWS_DIR: join(dir, "workflows"),
    BOBY_MEDIA_DIR: join(dir, "media"),
    BOBY_MEMORY_V2_BOOT_INDEX: "0",
  };
  if (confinement !== undefined) env.BOBY_ALLOWED_ROOTS_CONFINEMENT = confinement;
  return env;
}

test("production sans enveloppe : refus de démarrer, avec le remède dans le message", async () => {
  const sortie = await bootJusquaSortie(envDeBoot(undefined));
  assert.equal(sortie.code, 1, `sortie 1 attendue\n${sortie.stdout}\n${sortie.stderr}`);
  const trace = sortie.stdout + sortie.stderr;
  assert.match(trace, /BOBY_ALLOWED_ROOTS_CONFINEMENT absente ou invalide/);
  assert.match(trace, /refus de démarrer/);
  // Un refus qui ne dit pas comment repartir est un piège : le message doit
  // porter le remède.
  assert.match(trace, /Doppler/);
  // Et le serveur ne doit surtout PAS avoir commencé à servir.
  assert.equal(trace.includes("backend prêt"), false, "le backend ne doit pas être monté");
});

test("production avec une enveloppe entièrement invalide : même refus", async () => {
  // Chemin relatif + chemin inexistant : rien de valide n'en sort, donc c'est
  // équivalent à une absence — et ça doit être traité comme tel, pas comme une
  // enveloppe « posée » qui ne confinerait rien.
  const sortie = await bootJusquaSortie(
    envDeBoot(`relatif/x:${join(tmpdir(), "boby-inexistant-confinement")}`),
  );
  assert.equal(sortie.code, 1, `sortie 1 attendue\n${sortie.stdout}\n${sortie.stderr}`);
  const trace = sortie.stdout + sortie.stderr;
  assert.match(trace, /BOBY_ALLOWED_ROOTS_CONFINEMENT absente ou invalide/);
  // Le motif de chaque entrée écartée doit figurer : sans lui, l'opérateur ne
  // sait pas laquelle corriger.
  assert.match(trace, /chemin relatif/);
  assert.match(trace, /chemin inexistant/);
});
