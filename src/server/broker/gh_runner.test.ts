// Spec 025 PR 3 : T-SHELL-3, T-SHELL-4 et T-LEAK-1 (transport) sur un faux `gh` qui enregistre ce qu'il reçoit.
import "../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { dataPath } from "../data_root.ts";
import { ghWriteRunning, resolveGhBinary, runGhApi } from "./gh_runner.ts";

const SENTINEL = "github_pat_SENTINELLE0000000000000000000000000000000000";
const dir = realpathSync(mkdtempSync(join(tmpdir(), "boby-fake-gh-")));
const out = join(dir, "out");
function fakeGh(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n/usr/bin/env > "${out}.env"\npwd > "${out}.cwd"\nprintf '%s\\n' "$@" > "${out}.args"\n` +
    `cat > "${out}.stdin"\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}
const ok = fakeGh("gh", `printf 'HTTP/2.0 201 Created\\r\\nX-GitHub-Request-Id: R1\\r\\n\\r\\n{"id":7}'`);

it("T-SHELL-3 : binaire figé, jamais cherché dans PATH ; refus s'il est modifiable par un tiers ou sous une racine d'agent", () => {
  const userBin = join(dir, "home", ".local", "bin");
  mkdirSync(userBin, { recursive: true });
  writeFileSync(join(userBin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${userBin}:${saved}`;
  try {
    assert.throws(() => resolveGhBinary(join(userBin, "absent"), []), /introuvable/);
    assert.throws(() => resolveGhBinary("gh", []), /non absolu/);
  } finally {
    process.env.PATH = saved;
  }
  assert.equal(resolveGhBinary(ok, []), ok);
  assert.throws(() => resolveGhBinary(ok, [dir]), /racine/);
  const loose = fakeGh("gh-loose", "exit 0");
  chmodSync(loose, 0o757);
  assert.throws(() => resolveGhBinary(loose, []), /tiers/);
  mkdirSync(join(dir, "shared", "bin"), { recursive: true }); // ancêtre inscriptible par le groupe : `bin` remplaçable
  const nested = join(dir, "shared", "bin", "gh");
  writeFileSync(nested, "#!/bin/sh\n", { mode: 0o755 });
  chmodSync(join(dir, "shared"), 0o772);
  assert.throws(() => resolveGhBinary(nested, []), /tiers/);
  chmodSync(join(dir, "shared"), 0o1777); // sticky : l'entrée `bin` nous appartient, personne d'autre ne la renomme
  assert.equal(resolveGhBinary(nested, []), nested);
  chmodSync(join(dir, "shared"), 0o755);
});

it("T-SHELL-4 : environnement construit de zéro, cwd du courtier, cible dans le chemin de l'API", async () => {
  Object.assign(process.env, { GH_REPO: "evil/repo", GITHUB_TOKEN: "x", HTTPS_PROXY: "http://evil", GH_DEBUG: "api" });
  const response = await runGhApi({ ghPath: ok, token: SENTINEL, method: "POST", path: "/repos/o/r/issues/221/comments",
    body: { body: "Bonjour" } });
  assert.deepEqual(response, { status: 201, headers: { "x-github-request-id": "R1" }, body: { id: 7 } });
  const env = readFileSync(`${out}.env`, "utf8").trim().split("\n").map((l) => l.split("=")[0]).filter((k) => !["PWD", "SHLVL", "_", "NODE_V8_COVERAGE"].includes(k));
  assert.deepEqual(env.sort(), ["GH_CONFIG_DIR", "GH_HOST", "GH_NO_UPDATE_NOTIFIER", "GH_PROMPT_DISABLED", "GH_TOKEN", "HOME",
    "NO_COLOR", "PATH"]);
  assert.equal(readFileSync(`${out}.cwd`, "utf8").trim(), realpathSync(dataPath("broker", "gh")));
  assert.deepEqual(readFileSync(`${out}.args`, "utf8").trim().split("\n"),
    ["api", "--method", "POST", "/repos/o/r/issues/221/comments", "-i", "--input", "-"]);
  assert.equal(readFileSync(`${out}.stdin`, "utf8"), '{"body":"Bonjour"}');
  for (const path of ["repos/o/r", "/repos/o/../x", "/repos/o/r?x", "/repos/o/r?x=1&y", "/repos/o/r?x=1?y=2", "/repos/o/r?x=a b",
    "/repos/o/r?X=1", "/repos/o/r --hostname evil"]) {
    await assert.rejects(runGhApi({ ghPath: ok, token: SENTINEL, method: "GET", path }), /chemin/);
  }
  await assert.rejects(runGhApi({ ghPath: ok, token: SENTINEL, method: "POST", path: "/repos/o/r/issues/1/comments?x=1" }), /chemin/);
  await runGhApi({ ghPath: ok, token: SENTINEL, method: "GET", path: "/repos/o/r/issues/1/comments?since=2026-10-14T10:00:00Z&per_page=100&page=2" });
  assert.deepEqual(readFileSync(`${out}.args`, "utf8").trim().split("\n"),
    ["api", "--method", "GET", "/repos/o/r/issues/1/comments?since=2026-10-14T10:00:00Z&per_page=100&page=2", "-i"]);
});

it("T-LEAK-1 (transport) : le jeton n'apparaît dans aucune erreur ; délai dépassé et sortie illisible lèvent", async () => {
  const leaky = fakeGh("gh-leak", `echo "auth failed for $GH_TOKEN" >&2\nexit 1`);
  await assert.rejects(runGhApi({ ghPath: leaky, token: SENTINEL, method: "GET", path: "/user" }),
    (e: Error) => !e.message.includes(SENTINEL) && !e.message.includes("SENTINELLE") && /échec/.test(e.message));
  const slow = fakeGh("gh-slow", "sleep 5");
  await assert.rejects(runGhApi({ ghPath: slow, token: SENTINEL, method: "GET", path: "/user", timeoutMs: 200 }), /délai/);
  const garbled = fakeGh("gh-garbled", `printf 'HTTP/2.0 200 OK\\r\\n\\r\\n{tronqué'`);
  await assert.rejects(runGhApi({ ghPath: garbled, token: SENTINEL, method: "GET", path: "/user" }));
  const broken = fakeGh("gh-broken", `printf 'HTTP/2.0 201 Created\r\n\r\n'\necho "unexpected EOF" >&2\nexit 1`);
  await assert.rejects(runGhApi({ ghPath: broken, token: SENTINEL, method: "POST", path: "/repos/o/r/issues/1/comments" }), /échec/);
  const notFound = fakeGh("gh-404", `printf 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}'\nexit 1`);
  assert.equal((await runGhApi({ ghPath: notFound, token: SENTINEL, method: "GET", path: "/user" })).status, 404);
  const deaf = join(dir, "gh-deaf"); // quitte sans lire son entrée : EPIPE sur stdin, jamais un crash du serveur
  writeFileSync(deaf, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await assert.rejects(runGhApi({ ghPath: deaf, token: SENTINEL, method: "POST", path: "/x", body: { b: "x".repeat(4_000_000) } }));
  const stubborn = join(dir, "gh-stubborn"); // ferme son entrée puis reste en vie : il doit être tué
  writeFileSync(stubborn, `#!/bin/sh\necho $$ > "${out}.pid"\nexec 0<&-\nsleep 30\n`, { mode: 0o755 });
  await assert.rejects(runGhApi({ ghPath: stubborn, token: SENTINEL, method: "POST", path: "/x", body: { b: "x".repeat(4_000_000) } }));
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(Number(readFileSync(`${out}.pid`, "utf8")), 0));
  const split = fakeGh("gh-split", `printf 'HTTP/2.0 200 OK\r\n\r\n{"v":"\\303'\nsleep 0.3\nprintf '\\251"}'`);
  assert.deepEqual((await runGhApi({ ghPath: split, token: SENTINEL, method: "GET", path: "/user" })).body, { v: "é" });
  const empty = fakeGh("gh-empty", `printf 'HTTP/2.0 201 Created\\r\\n\\r\\n'`);
  assert.deepEqual(await runGhApi({ ghPath: empty, token: SENTINEL, method: "POST", path: "/repos/o/r/actions/runs/1/rerun-failed-jobs" }),
    { status: 201, headers: {} });
  const log = fakeGh("gh-log", `printf 'HTTP/2.0 200 OK\\r\\nContent-Type: text/plain\\r\\n\\r\\nlog 1\\nlog 2'`); // journal de job (PR 7b)
  assert.deepEqual(await runGhApi({ ghPath: log, token: SENTINEL, method: "GET", path: "/repos/o/r/actions/jobs/5/logs" }),
    { status: 200, headers: { "content-type": "text/plain" }, body: "log 1\nlog 2" });
  await assert.rejects(runGhApi({ ghPath: log, token: SENTINEL, method: "POST", path: "/repos/o/r/issues/1/comments" })); // POST : JSON exigé
});

it("« Refaire » : un `gh api` d'écriture encore vivant (orphelin d'un worker tué) est vu dans la table des processus", async () => {
  mkdirSync(join(dir, "lent"), { recursive: true });
  const slow = join(dir, "lent", "gh-pinned"); // binaire configuré (`BOBY_BROKER_GH_PATH`) d'un autre nom : constat Codex P1
  writeFileSync(slow, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
  const c = spawn(slow, ["api", "--method", "POST", "/repos/o/r/issues/1/comments", "-i", "--input", "-"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(ghWriteRunning(slow), true);
    assert.equal(ghWriteRunning(join(dir, "autre", "gh-pinned-v2")), true); // binaire configuré changé depuis : constat Codex P2
  } finally { c.kill("SIGKILL"); }
  await new Promise((r) => c.on("exit", r));
  assert.equal(ghWriteRunning(slow), false);
});
