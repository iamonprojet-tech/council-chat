import { strict as assert } from "node:assert";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { extractLoginPath, findOnPath, LOG_MAX_BYTES, MAX_RESTARTS, mergePath, PATH_END, PATH_PROBE, PATH_START, planLogRotation, restartDelay, serverEnv } from "./local-server.ts";

test("PATH du shell : lu entre les derniers marqueurs", () => {
  assert.equal(extractLoginPath(`bienvenue ${PATH_START}faux${PATH_END}\n${PATH_START}/opt/homebrew/bin:/usr/bin${PATH_END}`), "/opt/homebrew/bin:/usr/bin");
  assert.equal(extractLoginPath("rien"), null);
  assert.equal(extractLoginPath(`${PATH_START}sans fin`), null);
});

test("la sonde du shell rend bien le PATH entre les marqueurs", () => {
  const out = execFileSync("/bin/sh", ["-c", PATH_PROBE], { env: { PATH: "/x/bin:/usr/bin:/bin" }, encoding: "utf8" });
  assert.equal(extractLoginPath(out), "/x/bin:/usr/bin:/bin");
});

test("PATH fusionné : shell d'abord, sans doublon", () => {
  assert.equal(mergePath("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin", null), "/opt/homebrew/bin:/usr/bin:/bin");
});

test("environnement du serveur : sans variables Electron ni NODE_ENV de développement, données dans l'app", () => {
  const env = serverEnv({ HOME: "/Users/x", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--inspect", NODE_ENV: "development", COUNCIL_PORT: "1", A: undefined }, { dataRoot: "/data", path: "/bin" });
  assert.deepEqual(env, { HOME: "/Users/x", PATH: "/bin", BOBY_DATA_ROOT: "/data", BOBY_PROJECTS_ROOT: "/data/projects", BOBY_WORKSPACES_ROOT: "/data/workspaces", COUNCIL_PORT: "8787" });
  assert.equal(serverEnv({ BOBY_PROJECTS_ROOT: "/p" }, { dataRoot: "/data", path: "/bin" }).BOBY_PROJECTS_ROOT, "/p");
  assert.equal(serverEnv({ NODE_ENV: "test" }, { dataRoot: "/data", path: "/bin" }).NODE_ENV, undefined);
  assert.equal(serverEnv({ NODE_ENV: "production" }, { dataRoot: "/data", path: "/bin" }).NODE_ENV, "production");
});

test("relances espacées puis abandon", () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(restartDelay), [1000, 2000, 4000, 8000, 16000]);
  assert.equal(restartDelay(MAX_RESTARTS + 1), null);
});

test("rotation du journal", () => {
  assert.deepEqual(planLogRotation(LOG_MAX_BYTES - 1, "s.log"), []);
  assert.deepEqual(planLogRotation(LOG_MAX_BYTES, "s.log"), [["rm", "s.log.3"], ["mv", "s.log.2", "s.log.3"], ["mv", "s.log.1", "s.log.2"], ["mv", "s.log", "s.log.1"]]);
});

test("Node trouvé dans le PATH, dans l'ordre", () => {
  const has = new Set(["/opt/homebrew/bin/node", "/usr/local/bin/node"]);
  assert.equal(findOnPath("node", "/x:/opt/homebrew/bin:/usr/local/bin", (p) => has.has(p)), "/opt/homebrew/bin/node");
  assert.equal(findOnPath("node", "/x:/y", (p) => has.has(p)), null);
});
