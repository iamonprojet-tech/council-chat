// Spec 025 §6.2 : lancement de `gh api` par le courtier seul. Binaire figé et vérifié, jamais cherché dans PATH ;
// environnement construit de zéro (GH_TOKEN est le seul secret) ; cible toujours dans le chemin de l'API.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, sep } from "node:path";
import { killTree } from "../connectors/process.ts";
import { dataPath } from "../data_root.ts";
import { allowedRoots } from "../executor.ts";
import { redactText } from "../redact.ts";
import type { JsonValue } from "../continuity/canonical.ts";
import type { TransportResponse } from "./kinds/types.ts";

const DEFAULT_GH = ["/opt/homebrew/bin/gh", "/usr/bin/gh"];
const API_PATH = /^\/(?!.*\.\.)[A-Za-z0-9._~/-]+$/, QUERY = /^[a-z_]+=[A-Za-z0-9:._-]+(?:&[a-z_]+=[A-Za-z0-9:._-]+)*$/;

const trustedOwner = (path: string): boolean => [process.getuid?.(), 0].includes(statSync(path).uid);

/**
 * Remplaçable par un tiers = refus : le binaire et chacun de ses ancêtres doivent appartenir au propriétaire du
 * serveur (ou à root) et n'être inscriptibles que par lui, sauf un dossier « sticky » (comme /tmp) dont l'entrée
 * suivante lui appartient, puisque personne d'autre ne peut alors la renommer.
 */
function replaceableByOthers(real: string): boolean {
  if (!trustedOwner(real) || (statSync(real).mode & 0o022) !== 0) return true;
  for (let child = real, dir = dirname(real); child !== dir; child = dir, dir = dirname(dir)) {
    const mode = statSync(dir).mode;
    if (!trustedOwner(dir) || ((mode & 0o022) !== 0 && !((mode & 0o1000) !== 0 && trustedOwner(child)))) return true;
  }
  return false;
}

function agentRoots(): string[] {
  const confinement = (process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT ?? "").split(/[:\n]/).map((s) => s.trim()).filter(Boolean);
  return [...allowedRoots(), ...confinement].map((root) => { try { return realpathSync(root); } catch { return root; } });
}

/** Résolu une fois au démarrage du courtier ; `BOBY_BROKER_GH_PATH` remplace les emplacements par défaut. */
export function resolveGhBinary(override = process.env.BOBY_BROKER_GH_PATH, roots: string[] = agentRoots()): string {
  for (const candidate of override ? [override] : DEFAULT_GH) {
    if (!isAbsolute(candidate)) throw new Error("courtier: chemin de gh non absolu");
    let real: string;
    try { real = realpathSync(candidate); } catch { continue; }
    if (replaceableByOthers(real)) throw new Error("courtier: gh modifiable par un tiers");
    if (roots.some((root) => real === root || real.startsWith(root.endsWith(sep) ? root : root + sep))) {
      throw new Error("courtier: gh sous une racine autorisée aux agents");
    }
    return real;
  }
  throw new Error("courtier: gh introuvable");
}

function brokerGhHome(): string {
  const home = dataPath("broker", "gh");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  return home;
}

/** Réponse de `gh api -i` : ligne de statut, en-têtes, ligne vide, corps JSON éventuel ; en lecture, un corps `text/plain`
 *  (journal d'un job de CI, redirection suivie par gh) reste du texte. */
function parseResponse(raw: string, text: boolean): TransportResponse | null {
  const status = /^HTTP\/[\d.]+ (\d{3})/.exec(raw);
  if (status === null) return null;
  const split = /\r?\n\r?\n/.exec(raw);
  const head = split === null ? raw : raw.slice(0, split.index);
  const body = split === null ? "" : raw.slice(split.index + split[0].length).trim();
  const headers: Record<string, string> = {};
  for (const line of head.split(/\r?\n/).slice(1)) {
    const at = line.indexOf(":");
    if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  const plain = text && /^text\/plain\b/i.test(headers["content-type"] ?? "");
  return { status: Number(status[1]), headers, ...(body === "" ? {} : { body: plain ? body : JSON.parse(body) as JsonValue }) };
}

export interface GhApiRequest { ghPath: string; token: string; method: "GET" | "POST"; path: string; body?: JsonValue; timeoutMs?: number }

/**
 * Un seul appel `gh api`. Toute erreur (délai, sortie illisible) lève : après le départ d'un POST, l'appelant la
 * traite comme un résultat incertain (§4.1). Le jeton n'apparaît dans aucun message d'erreur.
 */
export function runGhApi(req: GhApiRequest): Promise<TransportResponse> {
  const [path, query, extra] = req.path.split("?"); // requête permise en lecture seulement (pagination, `since`)
  const queryOk = query === undefined || (req.method === "GET" && QUERY.test(query));
  if (!API_PATH.test(path) || extra !== undefined || !queryOk) return Promise.reject(new Error("courtier: chemin d'API refusé"));
  const home = brokerGhHome();
  const env = { GH_TOKEN: req.token, GH_HOST: "github.com", GH_CONFIG_DIR: home, HOME: home, PATH: "/usr/bin:/bin",
    GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  const args = ["api", "--method", req.method, req.path, "-i", ...(req.body === undefined ? [] : ["--input", "-"])];
  const clean = (text: string): string => redactText(text.split(req.token).join("[jeton]")).slice(0, 2_000);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(req.ghPath, args, { cwd: home, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = []; // décodés une fois à la fin : un caractère UTF-8 coupé entre deux paquets reste entier
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      killTree(child.pid);
      reject(new Error("courtier: délai dépassé pour gh api"));
    }, req.timeoutMs ?? 30_000);
    child.stdout.on("data", (d: Buffer) => stdout.push(d));
    child.stderr.on("data", (d: Buffer) => stderr.push(d));
    child.on("error", (error) => { clearTimeout(timer); reject(new Error(clean(`courtier: gh api : ${error.message}`))); });
    // Sans corps, gh ne lit pas stdin et peut l'avoir refermé en sortant : l'EPIPE qui en résulte sur Linux ne dit rien de la
    // réponse (lecture réussie), il est donc ignoré ; avec un corps, il reste un échec.
    child.stdin.on("error", (error) => { if (req.body === undefined) return; clearTimeout(timer); killTree(child.pid); reject(new Error(clean(`courtier: gh api : ${error.message}`))); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      try {
        const response = parseResponse(Buffer.concat(stdout).toString("utf8"), req.method === "GET");
        // gh sort en code 1 sur une réponse HTTP d'erreur, qui reste une réponse ; un succès HTTP avec une sortie
        // anormale (transport coupé, signal) est un échec, donc un résultat incertain après un POST.
        if (response === null || code === null || (code !== 0 && response.status < 400)) {
          throw new Error(`gh api : échec (code ${code ?? signal}) ${Buffer.concat(stderr).toString("utf8")}`);
        }
        resolvePromise(response);
      } catch (error) {
        reject(new Error(clean(`courtier: ${(error as Error).message}`)));
      }
    });
    if (req.body === undefined) child.stdin.end(); else child.stdin.end(JSON.stringify(req.body));
  });
}

/**
 * Un `gh api` d'écriture encore vivant sur la machine (orphelin d'un worker tué, `gh` étant lancé dans son propre groupe) ?
 * Reconnu à la forme exacte de ses arguments (`api --method POST <chemin> -i --input -`), quel que soit le binaire qui l'a
 * lancé, même configuré autrement lors d'un démarrage précédent (constats Codex P1 et P2) ; aussi le binaire courant et tout
 * `gh`. Table des processus illisible = oui (refus sûr pour « Refaire »).
 */
export function ghWriteRunning(ghPath: string): boolean {
  const ps = spawnSync("/bin/ps", ["-A", "-ww", "-o", "args="], { encoding: "utf8", timeout: 5_000 });
  if (ps.status !== 0 || typeof ps.stdout !== "string") return true;
  return ps.stdout.split("\n").some((line) => / api --method POST \/\S* -i --input -(?: |$)/.test(line)
    || line.includes(`${ghPath} api --method POST `) || /(?:^|\/)gh api --method POST /.test(line));
}
