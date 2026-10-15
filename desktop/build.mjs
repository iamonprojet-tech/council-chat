// Compile le processus principal et le préchargement en CommonJS (un fichier chacun).
import { build } from "esbuild";

const common = { bundle: true, platform: "node", format: "cjs", target: "node24", external: ["electron"], logLevel: "warning" };
await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs" });
await build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs" });
