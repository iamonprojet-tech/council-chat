import { tap } from "node:test/reporters";
import { preserveTestResults } from "./test-result-transport.mjs";

export default async function* completeTapReporter(source) {
  preserveTestResults("runner", process.stdout);
  yield* tap(source);
}
