import { defineConfig, type Plugin } from "vite";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createCanonicalJavaScriptInstrumenter } from "./scripts/diff-coverage-core.mjs";

const coverageEnabled = process.env.VITE_COVERAGE === "true";
const deployableOutDir = resolve(import.meta.dirname, "dist/web");
const webSourceRoot = resolve(import.meta.dirname, "src/web");
const requestedE2eOutDir = process.env.BOBY_E2E_WEB_DIST;
const requestedReleaseOutDir = process.env.BOBY_RELEASE_WEB_DIST;

function assertPrivateOwnedDirectory(path: string, label: string): void {
  const info = lstatSync(path);
  const uid = process.getuid?.();
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    realpathSync.native(path) !== path ||
    (uid !== undefined && info.uid !== uid) ||
    (info.mode & 0o777) !== 0o700
  ) {
    throw new Error(`${label} doit être un répertoire réel privé détenu par le processus`);
  }
}

export function validateE2eWebDist(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new Error("BOBY_E2E_WEB_DIST doit être absolu");
  }
  const lexical = resolve(path);
  const canonicalTmp = realpathSync.native(tmpdir());
  const parent = dirname(lexical);
  if (
    dirname(parent) !== canonicalTmp ||
    !basename(parent).startsWith("boby-e2e-") ||
    basename(lexical) !== "web-dist"
  ) {
    throw new Error("BOBY_E2E_WEB_DIST doit être le web-dist d’un laboratoire jetable privé");
  }
  assertPrivateOwnedDirectory(parent, "racine laboratoire E2E");
  assertPrivateOwnedDirectory(lexical, "BOBY_E2E_WEB_DIST");
  return lexical;
}

export function validateReleaseWebDist(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new Error("BOBY_RELEASE_WEB_DIST doit être absolu");
  }
  const lexical = resolve(path);
  const canonicalTmp = realpathSync.native(tmpdir());
  const parent = dirname(lexical);
  if (
    dirname(parent) !== canonicalTmp ||
    !basename(parent).startsWith("boby-release-") ||
    basename(lexical) !== "web-dist"
  ) {
    throw new Error("BOBY_RELEASE_WEB_DIST doit être le web-dist d’une build release jetable");
  }
  const parentInfo = lstatSync(parent);
  const uid = process.getuid?.();
  if (
    !parentInfo.isDirectory() ||
    parentInfo.isSymbolicLink() ||
    realpathSync.native(parent) !== parent ||
    (uid !== undefined && parentInfo.uid !== uid) ||
    (parentInfo.mode & 0o022) !== 0
  ) {
    throw new Error("racine build release non fiable");
  }
  assertPrivateOwnedDirectory(lexical, "BOBY_RELEASE_WEB_DIST");
  return lexical;
}

if (requestedE2eOutDir && requestedReleaseOutDir) {
  throw new Error("une build ne peut pas être E2E et release simultanément");
}

const buildOutDir = requestedE2eOutDir
  ? validateE2eWebDist(requestedE2eOutDir)
  : requestedReleaseOutDir
    ? validateReleaseWebDist(requestedReleaseOutDir)
    : deployableOutDir;
const canonicalDeployable = existsSync(deployableOutDir)
  ? realpathSync.native(deployableOutDir)
  : deployableOutDir;
if (
  requestedE2eOutDir &&
  (buildOutDir === canonicalDeployable || buildOutDir.startsWith(`${canonicalDeployable}${sep}`))
) {
  throw new Error("la build E2E ne peut pas cibler dist/web");
}
if (coverageEnabled && requestedReleaseOutDir) {
  throw new Error("une build release ne peut jamais être instrumentée");
}
if (coverageEnabled && !requestedE2eOutDir) {
  throw new Error("VITE_COVERAGE exige une sortie E2E jetable explicite");
}

export function resolvedE2eOutDirGuard(expectedOutDir: string): Plugin {
  return {
    name: "boby:resolved-e2e-outdir-guard",
    configResolved(config) {
      const finalOutDir = isAbsolute(config.build.outDir)
        ? resolve(config.build.outDir)
        : resolve(config.root, config.build.outDir);
      if (finalOutDir !== expectedOutDir) {
        throw new Error("la sortie Vite finale diverge du laboratoire E2E validé");
      }
    },
  };
}

export function instrumentOriginalUiSource(source: string, filename: string) {
  const instrumenter = createCanonicalJavaScriptInstrumenter(filename, {
    coverageGlobalScopeFunc: false,
    coverageGlobalScope: "globalThis",
    preserveComments: true,
    produceSourceMap: true,
    autoWrap: true,
  });
  const code = instrumenter.instrumentSync(source, filename);
  return {
    code,
    map: instrumenter.lastSourceMap(),
    coverage: instrumenter.lastFileCoverage(),
  };
}

export function originalSourceCoveragePlugin(): Plugin {
  return {
    name: "boby:original-source-coverage",
    enforce: "pre",
    transform(source, id) {
      // Le rendu SSR du laboratoire exécute RÉELLEMENT les composants : il est
      // instrumenté comme le navigateur, sur la source d'origine, pour que sa
      // couverture soit attribuée exactement — et non remappée depuis un module
      // transformé, ce qui corromprait la fusion c8.
      if (id.startsWith("\0")) return null;
      const filename = resolve(id.split("?", 1)[0]!);
      const sourceRelative = relative(webSourceRoot, filename);
      if (
        !sourceRelative ||
        sourceRelative === ".." ||
        sourceRelative.startsWith(`..${sep}`) ||
        isAbsolute(sourceRelative) ||
        !/\.tsx?$/.test(filename) ||
        /\.(?:test|spec)\.tsx?$/.test(filename)
      ) {
        return null;
      }
      const { code, map } = instrumentOriginalUiSource(source, filename);
      return { code, map };
    },
  };
}

// Le frontend vit dans src/web. En dev, Vite sert l'UI sur :5173 et
// relaie /api + /ws vers le backend Node (:8787).
// Tailwind v4 : plugin Vite + config CSS via @theme dans styles.css.
const backendPort = Number(process.env.COUNCIL_PORT || 8787);
export default defineConfig({
  root: "src/web",
  plugins: [
    ...(requestedE2eOutDir || requestedReleaseOutDir
      ? [resolvedE2eOutDirGuard(buildOutDir)]
      : []),
    ...(coverageEnabled ? [originalSourceCoveragePlugin()] : []),
    react(),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: {
      // 127.0.0.1 explicite : le backend bind cette adresse (évite ::1 / IPv6).
      "/api": `http://127.0.0.1:${backendPort}`,
      "/ws": { target: `ws://127.0.0.1:${backendPort}`, ws: true },
    },
  },
  build: {
    outDir: buildOutDir,
    sourcemap: coverageEnabled ? "inline" : false,
    // Les assets de la build PRÉCÉDENTE sont conservés volontairement.
    //
    // Les panneaux sont chargés en `lazy()` : un onglet ouvert avant un
    // déploiement garde en mémoire l'ancien manifeste et demandera un chunk
    // hashé qui n'existe plus. Vider le dossier à chaque build casse donc
    // toutes les sessions ouvertes (audit ticket unique 2026-08-10, P0 #2).
    // `main.tsx` recharge automatiquement dans ce cas, mais laisser les
    // anciens fichiers évite le rechargement pour un simple lazy-load.
    //
    // Le ménage est fait par `scripts/prune-stale-assets.mjs` (assets non
    // référencés ET plus vieux que 24 h), pas par le build.
    emptyOutDir: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          minSize: 20_000,
          groups: [
            { name: "react", test: /node_modules\/(?:react|react-dom|scheduler)\// },
            { name: "motion", test: /node_modules\/(?:framer-motion|motion-dom|motion-utils)\// },
            { name: "icons", test: /node_modules\/lucide-react\// },
            { name: "terminal", test: /node_modules\/@xterm\// },
            { name: "syntax", test: /node_modules\/(?:highlight\.js|react-syntax-highlighter|refractor)\// },
            { name: "vendor", test: /node_modules\// },
          ],
        },
      },
    },
  },
});
