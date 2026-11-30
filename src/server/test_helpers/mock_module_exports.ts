// Options de `mock.module` pour simuler `node:fs` : depuis Node 26, `namedExports`
// échoue (« Cannot redefine property: constants », propriété non configurable de
// fs) ; `exports` l'accepte (avec un `default` copié) mais n'existe pas sur Node 22 (CI).
export function mockModuleOptions(exports: Record<string, unknown>): object {
  return Number(process.versions.node.split(".")[0]) >= 26
    ? { exports: { ...exports, default: { ...exports } } }
    : { namedExports: exports };
}
