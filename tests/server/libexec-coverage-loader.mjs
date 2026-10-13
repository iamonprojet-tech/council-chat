import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";

// Sources exacts instrumentés une fois par le parent de test. Aucun outil
// système ni capacité supplémentaire n'est accordé au helper.
const prepared = JSON.parse(readFileSync(process.env.BOBY_LIBEXEC_COVERAGE_INPUT, "utf8"));
registerHooks({
  load(url, context, nextLoad) {
    const source = prepared.sources[url];
    if (source === undefined) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source };
  },
});
process.on("exit", () => {
  writeFileSync(join(prepared.reports, `${process.pid}.json`),
    JSON.stringify(globalThis.__coverage__ ?? {}) + "\n", { mode: 0o600 });
});
