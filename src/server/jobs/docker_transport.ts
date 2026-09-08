/**
 * Frontière causale du client Docker.
 *
 * Un code de sortie normal prouve seulement que le client a reçu une réponse.
 * Une terminaison par signal, timeout, erreur de spawn, status absent ou code
 * Docker réservé (125..127) ne permet pas de savoir si le daemon a déjà accepté
 * une mutation. Ces cas doivent donc garder le journal et fermer le runtime.
 */

export type DockerTransportUnknownKind =
  | "docker-client-signal"
  | "docker-client-timeout"
  | "docker-client-cancelled"
  | "docker-client-spawn-error"
  | "docker-client-reserved-status"
  | "docker-mutation-failed"
  | "docker-daemon-epoch-changed"
  | "docker-command-unknown";

export interface DockerCommandObservation {
  status: number | null;
  signal?: NodeJS.Signals | string | null;
  error?: Error | null;
  timedOut?: boolean;
  cancelled?: boolean;
}

export interface DockerCommandResult extends DockerCommandObservation {
  signal: NodeJS.Signals | string | null;
  error: Error | null;
  transportUnknown: boolean;
  transportUnknownKind: DockerTransportUnknownKind | null;
  stdout: string;
  stderr: string;
}

export interface DockerCommandResultLike extends DockerCommandObservation {
  transportUnknown?: boolean;
  transportUnknownKind?: DockerTransportUnknownKind | null;
  stdout?: string;
  stderr?: string;
}

export function classifyDockerTransportUnknown(
  observation: DockerCommandObservation,
): DockerTransportUnknownKind | null {
  if (observation.timedOut && observation.status === null) return "docker-client-timeout";
  if (observation.cancelled) return "docker-client-cancelled";
  if (observation.error) return "docker-client-spawn-error";
  if (observation.signal) return "docker-client-signal";
  if (observation.status === null) return "docker-command-unknown";
  if (observation.status >= 125 && observation.status <= 127) {
    return "docker-client-reserved-status";
  }
  return null;
}

export function dockerTransportUnknown(observation: DockerCommandObservation): boolean {
  return classifyDockerTransportUnknown(observation) !== null;
}

function errorOrNull(value: unknown): Error | null {
  if (value === undefined || value === null) return null;
  return value instanceof Error ? value : new Error(String(value));
}

function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  return Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
}

export function normalizeDockerCommandResult(
  result: DockerCommandResultLike,
): DockerCommandResult {
  const error = errorOrNull(result.error);
  const observation: DockerCommandObservation = {
    status: result.status,
    signal: result.signal ?? null,
    error,
    timedOut: result.timedOut === true,
    cancelled: result.cancelled === true,
  };
  const inferredKind = classifyDockerTransportUnknown(observation);
  const transportUnknown = result.transportUnknown === true || inferredKind !== null;
  return {
    ...observation,
    signal: observation.signal ?? null,
    error,
    transportUnknown,
    transportUnknownKind: transportUnknown
      ? result.transportUnknownKind ?? inferredKind ?? "docker-command-unknown"
      : null,
    stdout: text(result.stdout),
    stderr: text(result.stderr),
  };
}

const CONTROL_MUTATIONS = new Set([
  "attach", "commit", "cp", "create", "export", "kill", "pause", "rename",
  "restart", "rm", "start", "stop", "unpause", "update",
]);

const SCOPED_CONTROL_MUTATIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  builder: new Set(["build", "prune"]),
  buildx: new Set(["build", "create", "prune", "rm", "stop"]),
  container: new Set(CONTROL_MUTATIONS),
  image: new Set(["build", "import", "load", "prune", "pull", "push", "rm", "tag"]),
  network: new Set(["connect", "create", "disconnect", "prune", "rm"]),
  plugin: new Set(["create", "disable", "enable", "install", "push", "rm", "set", "upgrade"]),
  system: new Set(["prune"]),
  volume: new Set(["create", "prune", "rm"]),
};

function hasDetachFlag(args: readonly string[]): boolean {
  return args.some((arg) => arg === "-d" || arg === "--detach" || arg === "--detach=true");
}

/**
 * Commandes dont un status non-zéro est une réponse de contrôle ambiguë : le
 * daemon peut avoir appliqué la mutation avant de perdre la réponse. `run` et
 * `exec` foreground restent exclus car leur status est celui du process isolé.
 */
export function dockerCommandHasControlMutationOutcome(args: readonly string[]): boolean {
  const command = args[0] ?? "";
  if (command === "run" || command === "exec") return hasDetachFlag(args.slice(1));
  if (CONTROL_MUTATIONS.has(command)) return true;
  const scoped = SCOPED_CONTROL_MUTATIONS[command];
  return scoped?.has(args[1] ?? "") ?? false;
}

export function normalizeDockerCommandResultForArgs(
  args: readonly string[],
  result: DockerCommandResultLike,
): DockerCommandResult {
  const normalized = normalizeDockerCommandResult(result);
  if (!normalized.transportUnknown && normalized.status !== 0 &&
      dockerCommandHasControlMutationOutcome(args)) {
    return {
      ...normalized,
      transportUnknown: true,
      transportUnknownKind: "docker-mutation-failed",
    };
  }
  return normalized;
}

export function normalizeSpawnSyncResult(result: {
  status: number | null;
  signal?: NodeJS.Signals | string | null;
  error?: unknown;
  stdout?: unknown;
  stderr?: unknown;
}): DockerCommandResult {
  return normalizeDockerCommandResult({
    status: result.status,
    signal: result.signal ?? null,
    error: errorOrNull(result.error),
    stdout: text(result.stdout),
    stderr: text(result.stderr),
  });
}
