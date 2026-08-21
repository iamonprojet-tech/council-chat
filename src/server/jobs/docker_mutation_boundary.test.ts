import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

test("aucun helper Docker brut ne peut contourner la lease lifecycle", () => {
  const sandbox = source("src/server/jobs/docker-sandbox.ts");
  assert.doesNotMatch(sandbox, /wrapAgentForSandbox|WrappedAgentCommand/);

  const runner = source("src/server/jobs/runner.ts");
  assert.match(runner, /runInSandbox\(/);
  assert.doesNotMatch(runner, /command:\s*["']docker["']/);
});

test("la cage executor historique n'a plus aucun runner Docker à garder", () => {
  const cage = source("src/server/sandbox/executor_cage.ts");
  assert.match(cage, /EXECUTOR_CAGE_LIFECYCLE_WIRED\s*=\s*false/);
  // L'implémentation dormante est retirée de cette release : la garde n'a plus
  // rien à précéder, ce qui est strictement plus fort qu'un ordre de lignes.
  assert.doesNotMatch(cage, /deps\.runCommand|runExecutorInCage|spawn(?:Sync)?\s*\(/);
  assert.doesNotMatch(cage, /^import .*(?:docker-sandbox|sandbox_gateway|agent-builder)/m);
});

test("aucun appel produit de la cage n'existe hors de la garde preflight", () => {
  const executor = source("src/server/executor.ts");
  const gate = executor.indexOf("preflightExecutorCage(");
  assert.ok(gate >= 0, "la garde preflight doit exister dans le chemin produit");
  assert.equal([...executor.matchAll(/runExecutorInCage\(/g)].length, 0,
    "aucun runner de cage ne doit subsister dans le chemin produit");
  const refusal = executor.indexOf("Cage WorkOrder indisponible");
  assert.ok(refusal > gate, "la garde doit refuser sans condition");
  assert.ok(executor.indexOf("consumeAndCreateRun(") > refusal,
    "le refus doit précéder la consommation one-shot de l'approbation");
});

test("les probes projet hors lifecycle restent strictement read-only", () => {
  const guards = source("src/server/projects/guards.ts");
  for (const mutation of [
    "create", "run", "rm", "kill", "start", "stop", "restart", "connect",
    "disconnect", "prune", "build", "pull", "push", "load", "import",
  ]) {
    assert.doesNotMatch(
      guards,
      new RegExp(`\\[\\s*["'](?:container|network|image|volume)["']\\s*,\\s*["']${mutation}["']|\\[\\s*["']${mutation}["']`),
      `mutateur Docker interdit dans projects/guards.ts: ${mutation}`,
    );
  }
});

test("tous les outils Docker hors runtime refusent le daemon Boby dédié", () => {
  const tools = [
    "deploy/egress/derisk_real_cage_test.sh",
    "deploy/egress/proto_egress_test.sh",
    "deploy/sandbox/build-agent-claude.sh",
    "deploy/sandbox/build-agent-codex.sh",
    "deploy/sandbox/build-workspace-executor.sh",
    "deploy/sandbox/e2e-gateway-sandbox-codex.sh",
    "deploy/sandbox/e2e-gateway-sandbox.sh",
  ];
  for (const path of tools) {
    const script = source(path);
    assert.match(script, /DOCKER_HOST="\$\(\/bin\/bash "\$HERE\/\.\.\/docker-nonruntime-boundary\.sh"\)" \|\| exit 1/);
    assert.match(script, /export DOCKER_HOST/);
  }

  const boundary = source("deploy/docker-nonruntime-boundary.sh");
  assert.match(boundary, /BOBY_BUILD_DOCKER_HOST/);
  assert.match(boundary, /unix:\/\/\*\/boby-docker\/\*/);
  assert.match(boundary, /exit 1/);

  const makefile = source("Makefile");
  assert.match(makefile, /build-docker-guard:/);
  for (const target of ["observability", "sandbox", "sandbox-image"]) {
    assert.match(makefile, new RegExp(`^${target}: build-docker-guard`, "m"));
  }
});

test("le workspace Docker historique reste fermé avant tout mutateur et enferme egress", () => {
  const guards = source("src/server/projects/guards.ts");
  assert.match(guards, /REAL_WORKSPACE_SANDBOX_WIRED\s*=\s*false/);

  const workspace = source("src/server/projects/workspace-sandbox.ts");
  for (const name of [
    "runWorkspaceCommandInSandbox",
    "collectWorkspaceDiffInSandbox",
    "applyPatchInSandbox",
  ]) {
    const start = workspace.indexOf(`function ${name}`);
    assert.ok(start >= 0, `${name} absent`);
    const next = workspace.indexOf("\nexport ", start + 1);
    const body = workspace.slice(start, next < 0 ? workspace.length : next);
    const guard = body.indexOf("if (!isWorkspaceSandboxReady())");
    const mutations = [body.indexOf("runDocker("), body.indexOf("setupEgressNet(")]
      .filter((index) => index >= 0);
    assert.ok(guard >= 0 && mutations.length > 0 && guard < Math.min(...mutations),
      `${name}: garde lifecycle requise avant mutation`);
  }

  const callers: string[] = [];
  for (const entry of readdirSync(resolve(process.cwd(), "src/server"), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    const parent = entry.parentPath ?? entry.path;
    const path = resolve(parent, entry.name);
    if (path.endsWith("/projects/egress_net.ts")) continue;
    if (readFileSync(path, "utf8").includes("setupEgressNet")) {
      callers.push(path.slice(resolve(process.cwd()).length + 1));
    }
  }
  assert.deepEqual(callers.sort(), ["src/server/projects/workspace-sandbox.ts"]);

  const egress = source("src/server/projects/egress_net.ts");
  assert.doesNotMatch(egress, /spawn(?:Sync)?\s*\(|realRunner/);
  assert.match(egress, /interface EgressDeps\s*\{[\s\S]*?run\?:\s*CmdRunner/);
  assert.match(egress, /gcEgressByLabel\(label:\s*string,\s*run:\s*CmdRunner\)/);
  assert.match(egress, /gcAllEgressOrphans\(run:\s*CmdRunner\)/);
  assert.match(egress, /setupEgressNet\([\s\S]*?deps:\s*EgressDeps\)/);
  const setup = egress.indexOf("export function setupEgressNet");
  const guard = egress.indexOf("if (!run)", setup);
  const mutation = egress.indexOf('run("docker"', setup);
  assert.ok(setup >= 0 && guard > setup && mutation > guard,
    "setup egress doit refuser l'absence de runner lifecycle avant Docker");
});

test("le shutdown sécurité n'arme aucune deadline avant les deux drains", () => {
  const index = source("src/server/index.ts");
  assert.match(index, /securityTaint:\s*!lifecycleDrain\.cancelActive/);
  assert.match(index, /awaitSandboxDrain:\s*awaitSandboxLifecycleDrain/);
  assert.match(index, /awaitExecutorDrain:\s*awaitActiveRunsDrain/);

  const shutdown = source("src/server/security_shutdown.ts");
  const taint = shutdown.indexOf("if (options.securityTaint)");
  const awaitWork = shutdown.indexOf("await shutdownWork", taint);
  const deadline = shutdown.indexOf("options.deadline()", taint);
  assert.ok(taint >= 0 && awaitWork > taint && deadline > awaitWork,
    "la taint doit attendre le travail complet avant toute branche deadline");
});

test("Covenant production ne contient plus de client Docker mutateur", () => {
  const covenant = source("src/server/covenant/enforce.ts");
  assert.doesNotMatch(covenant, /runUnderCovenant|spawn(?:Sync)?\s*\(/);
});

test("les runners de couverture refusent eux aussi le socket runtime", () => {
  const shellCoverage = source("scripts/shell-coverage-runner.mjs");
  assert.match(shellCoverage, /BOBY_BUILD_DOCKER_HOST/);
  assert.match(shellCoverage, /\/boby-docker\\\//);
  assert.match(shellCoverage, /daemon runtime Boby interdit/);

  const workspaceTest = source("src/server/projects/workspace-sandbox.test.ts");
  assert.match(workspaceTest, /DOCKER_HOST\s*=\s*`unix:\/\/\$\{join\(TMP, "docker-unavailable\.sock"\)\}`/);

  const testEnv = source("scripts/test-runner-env.mjs");
  assert.match(testEnv, /BOBY_BUILD_DOCKER_HOST/);
  assert.match(testEnv, /socket\.includes\("\/boby-docker\/"\)/);
  assert.match(
    testEnv,
    /\/\^\\\/run\\\/user\\\/\\d\+\\\/boby-build-test\\\/\[A-Za-z0-9\]\[A-Za-z0-9\._-\]\*\\\/docker\\\.sock\$\//,
  );

  // Le runner ne branche le daemon éphémère qu'après la preuve runtime, et
  // retombe sinon sur le socket explicitement indisponible.
  const runner = source("scripts/test-all.mjs");
  assert.match(runner, /assertBuildTestDockerEndpoint\(DOCKER_TEST_ENV\.DOCKER_HOST/);
  assert.match(runner, /typeof DOCKER_TEST_ENV\.DOCKER_HOST === "string" &&/);
  assert.match(runner, /DOCKER_HOST: `unix:\/\/\$\{join\(ARTIFACT_DIR, "docker-unavailable\.sock"\)\}`/);

  const workspace = source("src/server/projects/workspace-sandbox.ts");
  assert.match(workspace, /env\.NODE_ENV === "test"/);
  assert.match(workspace, /env\.BOBY_TEST_WORKSPACE_SANDBOX === "1"/);
  assert.match(workspace, /env\.BOBY_BUILD_DOCKER_HOST === host/);
  assert.match(workspace, /!host\.includes\("\/boby-docker\/"\)/);
});
