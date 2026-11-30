// Option `node:test` pour un test qui ouvre un vrai pty (node-pty). Détecte la
// capacité elle-même : sur macOS, le `spawn-helper` des prebuilds node-pty est
// parfois installé sans bit exécutable (« posix_spawnp failed »). Test sauté et
// nommé plutôt que rouge ; Linux (forkpty, sans helper) : aucun effet.
import { spawn } from "node-pty";

export function ptyDisponible(): { skip: string | false } {
  if (process.platform !== "darwin") return { skip: false };
  try {
    spawn("/bin/sh", ["-c", "exit 0"], {}).kill();
    return { skip: false };
  } catch (error) {
    return { skip: `pty indisponible (${(error as Error).message}) : chmod +x node_modules/node-pty/prebuilds/*/spawn-helper` };
  }
}
