// Shim `node:fs` réservé à UN seul module (voir fs_toctou_resolve_hook.mjs) et
// à UNE seule fenêtre TOCTOU armée explicitement par le test.
//
// Règle de conception : aucune primitive n'est remplacée. `mkdirSync` délègue
// intégralement au vrai `node:fs`, puis — uniquement si le test a armé le
// chemin exact — matérialise une mutation externe RÉELLE du système de
// fichiers (rmSync + symlinkSync), exactement ce que ferait un processus
// concurrent entre le `mkdirSync` (l.166) et le `lstatSync` (l.167) de
// `ensurePrivateRoot`. Hors armement, ce module est un pass-through pur.
import * as realFs from "node:fs";

export * from "node:fs";

export function mkdirSync(path, options) {
  const out = realFs.mkdirSync(path, options);
  const armed = globalThis.__bobySandboxRootToctou;
  if (armed && path === armed) {
    // Une seule fois : la fenêtre n'est pas récurrente, le test reste déterministe.
    globalThis.__bobySandboxRootToctou = null;
    realFs.rmSync(path, { recursive: true, force: true });
    realFs.symlinkSync(`${path}-cible`, path);
  }
  return out;
}
