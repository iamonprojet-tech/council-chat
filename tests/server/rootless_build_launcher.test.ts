// Raccorde les tests runtime du lanceur rootless au runner release officiel,
// qui découvre uniquement src/**/*.test.ts et tests/server/*.test.ts.
await import("../../scripts/rootless-build-test.test.mjs");
