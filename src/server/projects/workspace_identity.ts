import { closeSync, constants as fsConstants, type Dirent, fstatSync, lstatSync, openSync, opendirSync, readSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

/**
 * Identité EXACTE du contenu testé, au moment du test.
 *
 * Sans elle, un reçu de vérification dit « les tests sont passés » sans dire SUR
 * QUOI : après une tentative d'auto-fix, le contenu a changé, et deux reçus
 * successifs devenaient indiscernables. On hache les fichiers suivis et non
 * suivis, leurs permissions et les cibles des liens, y compris .git et
 * node_modules lorsqu'ils font partie de la copie vérifiée.
 * Aucune commande Git ni écriture n'est effectuée.
 */
export function workspaceContentIdentity(repoPath: string): string | null {
  // Parcours de fichiers PUR, sans git.
  //
  // La première version appelait `git add -A` dans un index jetable. La revue
  // indépendante a montré le trou : le worktree est écrit par l'AGENT, et un
  // `.gitattributes` hostile référençant un `filter.<nom>.clean` ferait exécuter
  // une commande par le processus HÔTE au moment du `git add`. Calculer une
  // empreinte ne doit pas offrir un chemin d'exécution : on n'invoque donc plus
  // git du tout. Aucun filtre, aucune configuration, aucun sous-processus.
  /** Bornes mémoire : le contenu parcouru est écrit par l'agent. */
  const TAILLE_FICHIER_MAX = 32 * 1024 * 1024;
  const TOTAL_OCTETS_MAX = 512 * 1024 * 1024;
  const ENTREES_MAX = 20_000;
  const hash = createHash("sha256");
  let entreesTotal = 0;
  let octets = 0;
  const lireEntreesBornees = (dir: string): Dirent[] | null => {
    const entrees: Dirent[] = [];
    let lecteur;
    try {
      lecteur = opendirSync(dir);
      for (let entree = lecteur.readSync(); entree !== null; entree = lecteur.readSync()) {
        if (++entreesTotal > ENTREES_MAX) return null;
        entrees.push(entree);
      }
      return entrees;
    } catch { return null; }
    finally { try { lecteur?.closeSync(); } catch { /* rien à faire */ } }
  };
  const parcourir = (dir: string, prefixe: string): boolean => {
    let entrees;
    try {
      const st = lstatSync(dir);
      if (!st.isDirectory()) return false;
      hash.update(`d ${prefixe} ${(st.mode & 0o7777).toString(8)}\n`);
      entrees = lireEntreesBornees(dir);
      if (entrees === null) return false;
    } catch { return false; }
    for (const e of entrees.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const chemin = join(dir, e.name);
      const relatif = prefixe === "" ? e.name : `${prefixe}/${e.name}`;
      if (e.isSymbolicLink()) {
        // On hache la CIBLE déclarée, jamais son contenu : suivre un lien
        // sortirait du workspace.
        let cible = "";
        try { cible = readlinkSync(chemin); } catch { return false; }
        hash.update(`l ${relatif} ${cible}\n`);
        continue;
      }
      if (e.isDirectory()) {
        if (!parcourir(chemin, relatif)) return false;
        continue;
      }
      if (!e.isFile()) continue;
      // Ce contenu est écrit par l'AGENT. Deux dangers, tous deux relevés par la
      // revue indépendante :
      //   - lire sans borne (`unbounded-workspace-file-read`) : un seul très gros
      //     fichier épuisait la mémoire de l'hôte pendant un simple calcul
      //     d'empreinte ;
      //   - mesurer le CHEMIN puis lire le CHEMIN (`…-toctou-…`) : le fichier peut
      //     être remplacé ou agrandi entre les deux, ce qui contournait la borne.
      // On ouvre donc UNE fois, on mesure sur CE descripteur (`fstat`), et on lit
      // au plus la taille ainsi observée. Un dépassement fait rendre `null` :
      // « identité inconnue » est un état honnête, un crash de l'hôte non.
      // Aucun lien suivi ni attente bloquante si le type a changé depuis l'énumération.
      let fd: number;
      try { fd = openSync(chemin, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK); } catch { return false; }
      let contenu: Buffer;
      let mode: number;
      try {
        const st = fstatSync(fd);
        if (!st.isFile()) { closeSync(fd); return false; }
        mode = st.mode & 0o7777;
        if (st.size > TAILLE_FICHIER_MAX || octets + st.size > TOTAL_OCTETS_MAX) {
          closeSync(fd);
          return false;
        }
        const tampon = Buffer.allocUnsafe(st.size);
        let lu = 0;
        while (lu < tampon.length) {
          const n = readSync(fd, tampon, lu, tampon.length - lu, lu);
          if (n <= 0) break;
          lu += n;
        }
        const apres = fstatSync(fd);
        if (lu !== st.size || apres.size !== st.size || (apres.mode & 0o7777) !== mode) {
          closeSync(fd);
          return false;
        }
        contenu = tampon;
      } catch {
        try { closeSync(fd); } catch { /* déjà fermé */ }
        return false;
      }
      try { closeSync(fd); } catch { /* rien à faire */ }
      hash.update(`f ${relatif} ${mode.toString(8)} ${contenu.length}\n`);
      hash.update(contenu);
      octets += contenu.length;
    }
    return true;
  };
  return parcourir(repoPath, "") ? hash.digest("hex") : null;
}
