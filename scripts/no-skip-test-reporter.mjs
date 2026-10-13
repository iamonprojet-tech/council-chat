import { tap } from "node:test/reporters";
import { preserveTestResults } from "./test-result-transport.mjs";

/**
 * Reporter de gate pour les suites LIVE : conserve la sortie TAP standard,
 * mais transforme tout skip/todo en échec du processus après drainage complet.
 * Il consomme les événements structurés de node:test, jamais du texte humain.
 */
export default async function* noSkipTestReporter(source) {
  preserveTestResults("runner", process.stdout);
  const expectedRaw = process.env.BOBY_NO_SKIP_EXPECTED_TESTS ?? "";
  const expected = /^[1-9][0-9]*$/.test(expectedRaw) ? Number(expectedRaw) : null;
  const incomplete = [];
  let completed = 0;
  async function* inspect() {
    for await (const event of source) {
      if ((event.type === "test:pass" || event.type === "test:fail") &&
          event.data?.details?.type === "test") {
        completed++;
        if (event.data?.skip || event.data?.todo) {
          incomplete.push(event.data?.name ?? "test sans nom");
        }
      }
      yield event;
    }
  }
  yield* tap(inspect());
  if (expected === null || incomplete.length > 0 || completed !== expected) {
    throw new Error(
      `NO_SKIP_REPORTER_VIOLATION expected=${expected} completed=${completed} incomplete=${incomplete.join(" | ") || "none"}`,
    );
  }
}
