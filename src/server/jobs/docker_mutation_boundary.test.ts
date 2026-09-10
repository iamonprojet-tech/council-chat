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

test("la cage executor traverse uniquement le runner lifecycle commun", () => {
  const cage = source("src/server/sandbox/executor_cage.ts");
  assert.match(cage, /EXECUTOR_CAGE_LIFECYCLE_WIRED\s*=\s*true/);
  assert.match(cage, /deps\.runSandbox \?\? runInSandbox/);
  assert.doesNotMatch(cage, /runCli\(|execFile|\bspawn\s*\(/);
  assert.doesNotMatch(
    cage,
    /\[\s*["'](?:run|create|rm|kill|start|stop|restart|connect|disconnect|build|pull|push)["']/,
  );
});

test("preflight cage+Git précède consume, puis l'exécution passe par la cage", () => {
  const executor = source("src/server/executor.ts");
  const gate = executor.indexOf("const cage = internalDeps.preflightCage");
  assert.ok(gate >= 0, "la garde preflight doit exister dans le chemin produit");
  const gitGate = executor.indexOf("preflightSandboxProject(", gate);
  const consume = executor.indexOf("consumeAndCreateRun(", gitGate);
  const run = executor.indexOf("internalDeps.runCage ?? runExecutorInCage", consume);
  assert.ok(gitGate > gate && consume > gitGate,
    "les deux préflights doivent précéder la consommation one-shot");
  assert.ok(run > consume, "la cage doit être le runner du chemin sandbox");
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

test("le workspace Docker exige le lifecycle avant tout mutateur et enferme egress", () => {
  const guards = source("src/server/projects/guards.ts");
  assert.match(guards, /const lifecycleReady = isSandboxLifecycleReady\(\)/);
  assert.match(guards, /wired &&\s+lifecycleReady/);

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
    // `runDockerSousBail(` est le chemin sous journal lifecycle ; `runDocker(`
    // reste listé pour qu'un retour au chemin direct soit détecté ici.
    const mutations = [
      body.indexOf("runDocker("),
      body.indexOf("runDockerSousBail("),
      body.indexOf("setupEgressNet("),
    ].filter((index) => index >= 0);
    assert.ok(guard >= 0 && mutations.length > 0 && guard < Math.min(...mutations),
      `${name}: garde lifecycle requise avant mutation`);
  }

  // Frontière causale (condition documentée du verrou, `guards.ts:12-14`) : le
  // SEUL appel Docker direct qui subsiste est celui que `runDockerSousBail`
  // exécute lui-même À L'INTÉRIEUR du cadre du bail. Tous les points d'entrée
  // passent par le helper ; un retour au chemin direct ferait monter ce compte.
  const appelsDirects = workspace.split("await runDocker(").length - 1;
  assert.equal(appelsDirects, 1, `appels Docker hors bail : ${appelsDirects - 1}`);
  const appelsSousBail = workspace.split("await runDockerSousBail(").length - 1;
  assert.ok(appelsSousBail >= 11, `appels sous bail attendus, trouvé ${appelsSousBail}`);

  // Le bail, son nettoyage prouvé et l'identité du conteneur sont en place.
  for (const attendu of [
    "acquireSandboxLifecycleLease",
    "lease.runDockerCommandAsync",
    "strictCleanupSandboxRun",
    "lease.markClean()",
    "`boby-sbox-${lease.runId}`",
    // Un nettoyage non prouvé doit FAIRE ÉCHOUER l'appel, pas être avalé :
    // sinon un run dont les ressources n'ont pas disparu pourrait être
    // enregistré comme test « vérifié ».
    "erreurNettoyage",
    "disparition des ressources NON PROUVÉE",
  ]) {
    assert.ok(workspace.includes(attendu), `frontière causale incomplète : ${attendu} absent`);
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

test("le shutdown sécurité attend sandbox, exécuteur, moteur et constructions sans deadline", () => {
  const index = source("src/server/index.ts");
  assert.match(index, /securityTaint:\s*!lifecycleDrain\.cancelActive/);
  assert.match(index, /awaitSandboxDrain:\s*awaitSandboxLifecycleDrain/);
  assert.match(index, /awaitExecutorDrain:\s*async \(\) => \{\s*await awaitAllShutdownDrains\(\[awaitActiveRunsDrain, awaitEngineExecutionDrain, async \(\) => projectBuildsForShutdown\?\.drain\(\)\]\);\s*\}/);
  assert.match(index, /activeExecutorCount:\s*\(\) => getActiveRunCount\(\) \+ getActiveEngineExecutionCount\(\) \+ \(projectBuildsForShutdown\?\.activeCount \?\? 0\)/);

  const shutdown = source("src/server/security_shutdown.ts");
  assert.match(shutdown, /await awaitAllShutdownDrains\(\[options\.awaitSandboxDrain, options\.awaitExecutorDrain\]\)/);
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

  // La porte de la cage de vérification. Elle refusait TOUT socket contenant
  // `/boby-docker/`, par sous-chaîne — ce qui excluait aussi le daemon de test
  // et rendait MISSION-10 indémontrable. Le prédicat est désormais nommé et
  // nonce-scopé ; ce que cette garde vérifie, c'est que les protections n'ont
  // pas disparu au passage.
  const workspace = source("src/server/projects/workspace-sandbox.ts");
  // 1. verrou d'environnement : jamais armée hors NODE_ENV=test
  assert.match(workspace, /env\.NODE_ENV !== "test"/);
  // 2. opt-in explicite toujours exigé
  assert.match(workspace, /env\.BOBY_TEST_WORKSPACE_SANDBOX !== "1"/);
  // 3. l'endpoint doit être DÉCLARÉ par sa variable, jamais deviné
  assert.match(workspace, /BOBY_BUILD_DOCKER_HOST\?\.trim\(\) === host/);
  assert.match(workspace, /BOBY_SANDBOX_TEST_DOCKER_HOST\?\.trim\(\) === host/);
  // 4. le daemon de RUNTIME Boby et les sockets partagés restent rejetés,
  //    explicitement et pas seulement par la forme
  assert.match(workspace, /socket\.startsWith\(`\/run\/user\/\$\{uid\}\/boby-docker\/`\)/);
  assert.match(workspace, /socket === "\/var\/run\/docker\.sock"/);
  assert.match(workspace, /socket === `\/run\/user\/\$\{uid\}\/docker\.sock`/);
  // 5. les deux formes acceptées restent confinées au nonce éphémère
  assert.match(workspace, /boby-build-test\\\/\[A-Za-z0-9\]/);
});
