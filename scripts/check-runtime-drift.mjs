#!/usr/bin/env node
// Gate de dérive runtime (BOBY-AUDIT-0007).
//
// Compare, par empreinte SHA-256, les unités systemd et les scripts `libexec`
// INSTALLÉS sur l'hôte à leurs sources versionnées. Un fichier de production
// sans source versionnée est une décision que personne ne peut relire ni
// restaurer ; une source qui a divergé de l'installé est un mensonge du dépôt.
//
// Sortie 0 = aucun écart non déclaré. Sortie 1 = écart à traiter.
// Les écarts ASSUMÉS sont déclarés dans ATTENDUS ci-dessous et justifiés dans
// deploy/RUNTIME_OVERRIDES.md — jamais tolérés en silence.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(import.meta.dirname, "..");

/** installé → source versionnée */
const APPARIEMENTS = [
  ["/etc/systemd/system/boby.service", "deploy/systemd/boby.service"],
  ["/etc/systemd/system/boby-backup.service", "deploy/systemd/boby-backup.service"],
  ["/etc/systemd/system/boby-backup.timer", "deploy/systemd/boby-backup.timer"],
  ["/etc/systemd/system/boby-docker-reset.service", "deploy/systemd/boby-docker-reset.service"],
  ["/etc/systemd/system/boby-agent.slice", "deploy/egress/boby-agent.slice"],
  ["/etc/systemd/system/boby-docker-monitor.service", "deploy/systemd/boby-docker-monitor.service"],
  ["/etc/systemd/system/boby-docker-monitor-failure.service", "deploy/systemd/boby-docker-monitor-failure.service"],
  ["/etc/systemd/system/boby-docker-ready.service", "deploy/systemd/boby-docker-ready.service"],
  ["/etc/systemd/system/boby-reset-reconcile.service", "deploy/systemd/boby-reset-reconcile.service"],
  ["/etc/systemd/system/boby.service.d/grok-rw.conf", "deploy/systemd/boby.service.d/grok-rw.conf"],
  ["/etc/systemd/system/boby.service.d/nodeenv.conf", "deploy/systemd/boby.service.d/nodeenv.conf"],
  ["/etc/systemd/system/boby.service.d/zz-g1a-security.conf", "deploy/systemd/boby.service.d/zz-g1a-security.conf"],
  ["/etc/systemd/system/boby-docker-reset.service.d/10-root-helper.conf", "deploy/systemd/boby-docker-reset.service.d/10-root-helper.conf"],
  ["/etc/systemd/system/boby-docker-reset.service.d/zz-g1a-operator-gate.conf", "deploy/systemd/boby-docker-reset.service.d/zz-g1a-operator-gate.conf"],
  ["/usr/local/libexec/boby/boby-docker-monitor.mjs", "deploy/libexec/boby-docker-monitor.mjs"],
  ["/usr/local/libexec/boby/boby-docker-monitor-failure.mjs", "deploy/libexec/boby-docker-monitor-failure.mjs"],
  ["/usr/local/libexec/boby/boby-docker-ready.mjs", "deploy/libexec/boby-docker-ready.mjs"],
  ["/usr/local/libexec/boby/reset-gate.mjs", "deploy/libexec/reset-gate.mjs"],
  ["/usr/local/libexec/boby/reset-boby-docker.sh", "deploy/sandbox/reset-boby-docker.sh"],
  ["/etc/systemd/system/boby.service.d/99-boby-process-fence.conf", "deploy/systemd/boby.service.d/99-boby-process-fence.conf"],
  ["/etc/systemd/system/boby.service.d/99-hardening.conf", "deploy/systemd/boby.service.d/99-hardening.conf"],
  ["/etc/systemd/system/boby.service.d/sandbox-gateway.conf", "deploy/systemd/boby.service.d/sandbox-gateway.conf"],
];

/**
 * Écarts ASSUMÉS, justifiés dans deploy/RUNTIME_OVERRIDES.md.
 * Chaque entrée doit porter sa raison : un tableau d'exceptions sans motif
 * redevient une dérive, simplement mieux cachée.
 */
const ATTENDUS = new Map([
  ["/usr/local/libexec/boby/publish-docker-epoch.mjs",
   "DIVERGENT assumé : l'installé est plus strict que la source (§4 RUNTIME_OVERRIDES.md)"],
  ["/etc/systemd/system/boby.service.d/repair.conf",
   "override d'hôte, neutralisé par zz-g1a-security.conf (§2)"],
  ["/etc/systemd/system/boby-vllm-tunnel.service",
   "résidu à retirer, délibérément non versionné (§3)"],
  ["/etc/systemd/system/boby.service.bak-1779447552", "résidu de sauvegarde (§3)"],
  ["/etc/systemd/system/boby.service.d/deep-search.conf.disabled-20260727", "drop-in neutralisé (§3)"],
  ["/home/ubuntu/.config/systemd/user/docker.service", "artefact dockerd-rootless-setuptool (§2)"],
  ["/home/ubuntu/.config/systemd/user/ssh-tunnel-pod.service", "résidu pod externe (§3)"],
]);

function sha256(path) {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch (err) {
    if (err.code !== "EACCES") return { erreur: err.code ?? String(err) };
    // Certains helpers sont 0750 root (ex. reset-boby-docker.sh). On tente une
    // LECTURE SEULE privilégiée ; si elle n'est pas disponible, on le dit au
    // lieu de supposer la conformité — « illisible » n'est pas « conforme ».
    const r = spawnSync("sudo", ["-n", "cat", path], { encoding: "buffer" });
    if (r.status === 0 && r.stdout) {
      return createHash("sha256").update(r.stdout).digest("hex");
    }
    return { erreur: "EACCES", nonVerifiable: true };
  }
}

export function checkRuntimeDrift({
  repo = REPO,
  appariements = APPARIEMENTS,
  attendus = ATTENDUS,
  racines = ["/etc/systemd/system", "/usr/local/libexec/boby"],
  readHash = sha256,
} = {}) {
  const lignes = [];
  let ecarts = 0;
  let nonVerifiables = 0;

  // Les appariements décrivent des fichiers réguliers, pas des alias. Même une
  // exception de contenu n'autorise pas implicitement un lien symbolique.
  function inspecter(chemin) {
    try {
      const st = lstatSync(chemin);
      if (st.isSymbolicLink()) {
        lignes.push(`LIEN_SYMBOLIQUE         ${chemin}`);
        ecarts += 1;
        return null;
      }
      return st;
    } catch (err) {
      lignes.push(`NON_VÉRIFIABLE(${err.code ?? "erreur"}) ${chemin}`);
      nonVerifiables += 1;
      return null;
    }
  }

  for (const [installe, source] of appariements) {
    const cheminSource = join(repo, source);
    const stInstalle = inspecter(installe);
    const stSource = inspecter(cheminSource);
    if (!stInstalle || !stSource) continue;
    if (!stInstalle.isFile() || !stSource.isFile()) {
      lignes.push(`TYPE_INATTENDU          ${installe} → ${source}`);
      ecarts += 1;
      continue;
    }
    const a = readHash(installe);
    const b = readHash(cheminSource);
    if (typeof a !== "string") {
      // Illisible ≠ conforme : on ne suppose jamais l'égalité. Un fichier
      // seulement lisible en root est compté à part — ce n'est pas un écart
      // constaté, c'est une VÉRIFICATION MANQUANTE, et les deux ne se
      // confondent pas.
      if (a.nonVerifiable) {
        lignes.push(`NON_VÉRIFIABLE(root)    ${installe}`);
        nonVerifiables += 1;
        continue;
      }
      lignes.push(`ILLISIBLE(${a.erreur})   ${installe}`);
      ecarts += 1;
      continue;
    }
    if (a === b) lignes.push(`MATCH                   ${installe}`);
    else {
      lignes.push(`DIVERGENT               ${installe} ≠ ${source}`);
      ecarts += 1;
    }
  }

  // Tout fichier installé non apparié et non déclaré est une dérive.
  const apparies = new Set(appariements.map(([i]) => i));
  function inventorier(dir, filtrerNoms = false) {
    const st = inspecter(dir);
    if (!st) return;
    if (!st.isDirectory()) {
      lignes.push(`TYPE_INATTENDU          ${dir}`);
      ecarts += 1;
      return;
    }
    let noms;
    try { noms = readdirSync(dir); } catch (err) {
      lignes.push(`NON_VÉRIFIABLE(${err.code ?? "erreur"}) ${dir}`);
      nonVerifiables += 1;
      return;
    }
    for (const nom of noms) {
      if (filtrerNoms && !nom.startsWith("boby")) continue;
      const chemin = join(dir, nom);
      if (apparies.has(chemin)) continue; // déjà contrôlé, y compris son type
      const entree = inspecter(chemin);
      if (!entree) continue;
      if (entree.isDirectory()) { inventorier(chemin); continue; }
      if (entree.isFile() && attendus.has(chemin)) continue;
      lignes.push(`NON_VERSIONNÉ           ${chemin}`);
      ecarts += 1;
    }
  }
  for (const racine of racines) {
    // Dans le répertoire dédié libexec, tous les noms sont dans le périmètre.
    // Dans systemd, seules les entrées Boby le sont (pas les autres services).
    inventorier(racine, !racine.endsWith("/libexec/boby"));
  }

  return { lignes: lignes.sort(), ecarts, nonVerifiables };
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) {
  const { lignes, ecarts, nonVerifiables } = checkRuntimeDrift();
  for (const ligne of lignes) console.log(ligne);
  console.log(`\nécarts non déclarés : ${ecarts}`);
  console.log(`écarts assumés      : ${ATTENDUS.size} (voir deploy/RUNTIME_OVERRIDES.md)`);
  console.log(`non vérifiables     : ${nonVerifiables} (lisibles seulement en root)`);

  // Revue indépendante (MEDIUM `runtime-drift-fail-open`) : un fichier ILLISIBLE
  // n'est pas un fichier conforme. Le compteur existait, mais la sortie ne
  // dépendait que de `ecarts` — la gate rendait donc 0 alors qu'un helper runtime
  // privilégié pouvait diverger de sa source sans que personne le voie. C'est le
  // contraire de ce que le finding 0007 demande : le dépôt doit dire la vérité sur
  // ce qui tourne, et « je n'ai pas pu regarder » n'est pas « c'est identique ».
  if (nonVerifiables > 0) {
    console.error(
      `\ncheck-runtime-drift — ÉCHEC : ${nonVerifiables} fichier(s) installé(s) n'ont pas pu ` +
      `être lus, même avec l'élévation. Leur conformité est INCONNUE, pas acquise.`,
    );
  }
  process.exit(ecarts > 0 || nonVerifiables > 0 ? 1 : 0);
}
