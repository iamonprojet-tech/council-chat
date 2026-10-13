// Option `node:test` pour un test qui dépend d'une facilité PROPRE À LINUX :
// procfs (/proc/<pid>/stat, /proc/self/fd), util-linux (flock, prlimit),
// systemd, PATH_MAX 4096, noms de fichiers non UTF-8 (ext4)…
//
// Hors Linux, le test est SAUTÉ en nommant la dépendance : un test sauté reste
// visible dans le rapport (`# skipped`), contrairement à un test rendu vert par
// omission ou à une assertion affaiblie. Sous Linux (CI, VPS) : aucun effet.
//
// Usage : `test("…", linuxOnly("flock(1) util-linux"), () => { … })`.
export function linuxOnly(dependency: string): { skip: string | false } {
  return { skip: process.platform === "linux" ? false : `Linux requis : ${dependency}` };
}
