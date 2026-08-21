export function buildTestDockerSocket(host: unknown): string | null;

export function assertBuildTestDockerEndpoint(
  host: unknown,
  deps: {
    lstatSync: (path: string) => { isSocket(): boolean };
    realpathSync: (path: string) => string;
  },
): string;

export function safeDockerTestEnv(
  env: Record<string, unknown>,
): Record<string, string>;
