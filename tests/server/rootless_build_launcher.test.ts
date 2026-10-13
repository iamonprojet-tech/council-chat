// Raccorde les tests runtime du lanceur rootless au runner release officiel,
// qui découvre uniquement src/**/*.test.ts et tests/server/*.test.ts.
import { test } from "node:test";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";

// Le lanceur rootless vit sous /run/user/<uid> (XDG_RUNTIME_DIR, systemd-logind) :
// hors Linux, ses tests sont déclarés sautés plutôt qu'absents ou verts par omission.
const LINUX_RUN_USER = linuxOnly("/run/user/<uid>/boby-build-test (XDG_RUNTIME_DIR systemd-logind) et daemon Docker rootless");
if (LINUX_RUN_USER.skip === false) await import("../../scripts/rootless-build-test.test.mjs");
else test("rootless build : tests runtime du lanceur", LINUX_RUN_USER, () => {});
