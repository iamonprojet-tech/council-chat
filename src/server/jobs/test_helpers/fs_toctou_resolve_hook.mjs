// Hook de résolution scopé : SEUL `sandbox_lifecycle.ts` voit le shim `node:fs`.
// Tout autre module (y compris le shim lui-même) reçoit le vrai `node:fs`.
const SHIM = new URL("./fs_toctou_shim.mjs", import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (specifier === "node:fs" && context.parentURL?.endsWith("/sandbox_lifecycle.ts")) {
    return { url: SHIM, shortCircuit: true, format: "module" };
  }
  return next(specifier, context);
}
