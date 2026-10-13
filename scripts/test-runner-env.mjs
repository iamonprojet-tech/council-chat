/**
 * Branche uniquement les suites Docker autorisées sur le daemon de build/test.
 * Le socket runtime Boby reste interdit et aucune identité lifecycle n'est copiée.
 *
 * Seul endpoint recevable : un socket éphémère nommé par nonce sous
 * /run/user/<uid>/boby-build-test/. Sont refusés le socket partagé
 * /run/user/<uid>/docker.sock, le socket runtime Boby
 * /run/user/<uid>/boby-docker/docker.sock, l'endpoint implicite (variable
 * absente ou vide), TCP/SSH et tout chemin hors boby-build-test.
 */
const BUILD_TEST_SOCKET = /^\/run\/user\/\d+\/boby-build-test\/[A-Za-z0-9][A-Za-z0-9._-]*\/docker\.sock$/;

export function buildTestDockerSocket(host) {
  if (typeof host !== "string") return null;
  const trimmed = host.trim();
  if (!trimmed.startsWith("unix://")) return null;
  const socket = trimmed.slice("unix://".length);
  if (socket.includes("/boby-docker/") || !BUILD_TEST_SOCKET.test(socket)) return null;
  return socket;
}

/**
 * Preuve runtime : le chemin accepté lexicalement doit être un vrai socket, non
 * redirigé. Un lien symbolique replacerait la mutation hors du daemon éphémère.
 */
export function assertBuildTestDockerEndpoint(host, deps) {
  const socket = buildTestDockerSocket(host);
  if (socket === null) throw new Error(`endpoint Docker de test refusé : ${String(host)}`);
  if (deps.realpathSync(socket) !== socket) {
    throw new Error(`endpoint Docker de test redirigé : ${socket}`);
  }
  if (!deps.lstatSync(socket).isSocket()) {
    throw new Error(`endpoint Docker de test non socket : ${socket}`);
  }
  return socket;
}

/**
 * Frontière du daemon LIVE de build/test. `sandbox_lifecycle` exige un segment
 * `/boby-docker/` dans le chemin du socket ; ce segment reste ici confiné au
 * nonce éphémère `/run/user/<uid>/boby-build-test/<nonce>/boby-docker/`. Le
 * runtime Boby `/run/user/<uid>/boby-docker/docker.sock` et le socket partagé
 * `/run/user/<uid>/docker.sock` ne peuvent donc jamais correspondre.
 */
const LIVE_SANDBOX_SOCKET =
  /^\/run\/user\/(\d+)\/boby-build-test\/[A-Za-z0-9][A-Za-z0-9._-]*\/boby-docker\/docker\.sock$/;

export function liveSandboxDockerSocket(host) {
  if (typeof host !== "string") return null;
  const trimmed = host.trim();
  if (!trimmed.startsWith("unix://")) return null;
  const socket = trimmed.slice("unix://".length);
  const match = LIVE_SANDBOX_SOCKET.exec(socket);
  if (!match) return null;
  const uid = match[1];
  if (socket === `/run/user/${uid}/docker.sock` ||
      socket.startsWith(`/run/user/${uid}/boby-docker/`)) {
    return null;
  }
  return socket;
}

/**
 * Env des suites live jobs/sandbox : le daemon dédié n'est branché qu'après
 * preuve que le socket, l'epoch et le data-root sont ceux du nonce éphémère.
 * Toute pièce manquante ou redirigée rend un env vide (fail-closed).
 */
export function safeLiveSandboxDockerEnv(env, deps) {
  const host = typeof env.BOBY_SANDBOX_TEST_DOCKER_HOST === "string"
    ? env.BOBY_SANDBOX_TEST_DOCKER_HOST.trim()
    : "";
  const socket = liveSandboxDockerSocket(host);
  const epochFile = typeof env.BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE === "string"
    ? env.BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE.trim()
    : "";
  const dataRoot = typeof env.BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT === "string"
    ? env.BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT.trim()
    : "";
  if (socket === null || !epochFile.startsWith("/") || !dataRoot.startsWith("/")) return {};
  if (deps.realpathSync(socket) !== socket || !deps.lstatSync(socket).isSocket()) return {};
  if (deps.realpathSync(epochFile) !== epochFile || !deps.lstatSync(epochFile).isFile()) return {};
  return {
    DOCKER_HOST: `unix://${socket}`,
    BOBY_DOCKER_REQUIRE_DEDICATED: "1",
    BOBY_DOCKER_SOCKET_PATH: socket,
    BOBY_DOCKER_EPOCH_FILE: epochFile,
    BOBY_DOCKER_DATA_ROOT: dataRoot,
  };
}

export function safeDockerTestEnv(env) {
  const host = typeof env.BOBY_BUILD_DOCKER_HOST === "string"
    ? env.BOBY_BUILD_DOCKER_HOST.trim()
    : "";
  if (buildTestDockerSocket(host) === null) return {};
  return {
    DOCKER_HOST: host,
    BOBY_BUILD_DOCKER_HOST: host,
    BOBY_TEST_WORKSPACE_SANDBOX: "1",
    // L'opt-in fait PARTIE du câblage, il n'en est pas un réglage séparé.
    // `workspaceSandboxUnreadyReason()` exige les deux : la porte de test
    // (`BOBY_TEST_WORKSPACE_SANDBOX=1` + NODE_ENV=test + endpoint nonce) DÉBLOQUE
    // le verrou de version, puis `optIn` (BOBY_SANDBOX_ACTIVE) est vérifié juste
    // après. Déclarer la cage câblée sans l'opt-in produisait un refus
    // « exécution sur l'hôte REFUSÉE (opt-in sandbox absent) » : les 7 preuves
    // E2E de `src/server/continuity` échouaient donc à la première campagne où
    // elles ont RÉELLEMENT tourné. Le défaut était masqué tant que ces suites
    // n'étaient jamais exécutées.
    BOBY_SANDBOX_ACTIVE: "true",
  };
}
