const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

/**
 * Le connecteur simulé n'est autorisé que dans un processus explicitement lancé
 * comme test. Une variable oubliée dans le service de production ne suffit donc
 * jamais à réintroduire de fausses réponses dans le workspace.
 */
export function mockConnectorEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const runtime = (env.NODE_ENV ?? "").trim().toLowerCase();
  const enabled = TRUE_VALUES.has(
    (env.BOBY_ENABLE_MOCK ?? "").trim().toLowerCase(),
  );
  return runtime === "test" && enabled;
}
