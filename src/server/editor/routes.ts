// Éditeur de code "Cursor-in-boby" — API fichiers + édition IA.
//
// Première tranche d'un éditeur de code avec IA INTÉGRÉE, branché sur le relais LLM de boby
// (getConnector("claude")). L'éditeur opère dans un WORKSPACE DÉDIÉ et CLOISONNÉ
// (BOBY_EDITOR_ROOT, défaut data/editor-workspace/) — JAMAIS le repo boby ni le FS hôte.
//
// Cloisonnement (durci après audit Codex 8-juin — symlink/DoS/LLM-trust) :
//   - safePath() résout le chemin PUIS vérifie le chemin RÉEL (realpath) dans la racine réelle :
//     bloque ../, chemins absolus, ET les évasions par symlink (leaf ou ancêtre).
//   - Allowlist d'extensions texte (TEXT_EXT) + refus des dotfiles (.env, etc.).
//   - Arborescence bornée : profondeur, nb d'entrées, et symlinks ignorés.
//   - ai-edit : instruction et sortie LLM plafonnées, timeout coopératif, output = UNTRUSTED
//     (jamais auto-sauvé, jamais exécuté ; l'utilisateur valide côté UI).
//
// Routes (toutes derrière l'auth session globale d'app.ts) :
//   GET  /api/editor/tree                      → arborescence des fichiers du workspace
//   GET  /api/editor/file?path=rel             → { path, content, base_revision } d'un fichier texte
//   POST /api/editor/file { path, content, base_revision? } → crée un fichier (409 s'il existe) ou
//        remplace l'existant SI base_revision = empreinte de la version actuelle (sinon 409)
//   POST /api/editor/ai-edit { path, content, instruction } → renvoie { edited } produit par l'IA boby

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  ftruncateSync,
  writeSync,
  statSync,
  lstatSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { resolve, join, relative, dirname, sep, basename } from "node:path";
import { getConnector } from "../connectors/registry.ts";
import { dataPath } from "../data_root.ts";

// BOBY-AUDIT-0009 : même racine de données que le reste du serveur.
const EDITOR_ROOT = process.env.BOBY_EDITOR_ROOT
  ? resolve(process.env.BOBY_EDITOR_ROOT)
  : dataPath("editor-workspace");
// Connecteur LLM utilisé par ai-edit. Défaut "claude" ; surchargeable (ex. "mock" en test).
const EDITOR_CONNECTOR = process.env.BOBY_EDITOR_CONNECTOR ?? "claude";
/** Empreinte d'un contenu : le client la renvoie à la sauvegarde pour prouver qu'il part de la version actuelle. */
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const MAX_FILE_BYTES = 1_000_000; // 1 Mo : éditeur de code, pas de binaires/gros fichiers
const MAX_TREE_ENTRIES = 2000;
const MAX_TREE_DEPTH = 12; // borne la récursion (anti-DoS profondeur)
const MAX_INSTRUCTION_CHARS = 8_000; // consigne IA bornée
const AI_TIMEOUT_MS = 60_000;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);
const TEXT_EXT =
  /\.(ts|tsx|js|jsx|mjs|cjs|json|md|txt|css|scss|html|htm|py|sh|yml|yaml|toml|env|sql|go|rs|java|c|h|cpp|rb|php|vue|svelte|xml|ini|conf|gitignore|dockerfile)$/i;

// Crée le workspace + un fichier d'exemple au 1er accès, pour que l'éditeur ne soit jamais vide.
function ensureWorkspace(): void {
  if (!existsSync(EDITOR_ROOT)) mkdirSync(EDITOR_ROOT, { recursive: true });
  const welcome = join(EDITOR_ROOT, "bienvenue.md");
  if (!existsSync(welcome)) {
    writeFileSync(
      welcome,
      [
        "# Éditeur boby 🖱️",
        "",
        "Ceci est un éditeur de code avec IA intégrée, dans boby.",
        "",
        "- Ouvre un fichier dans l'arborescence à gauche.",
        "- Édite-le, puis 💾 Sauver.",
        "- Dans le panneau IA à droite : décris une modif, l'IA de boby réécrit le fichier.",
        "",
        "Workspace cloisonné : `data/editor-workspace/` (pas d'accès au reste du disque).",
        "",
      ].join("\n"),
      "utf8",
    );
  }
}

/** Racine RÉELLE (symlinks résolus). Le workspace est garanti présent. */
function realRoot(): string {
  ensureWorkspace();
  return realpathSync(EDITOR_ROOT);
}

/** Un basename est-il un fichier texte éditable (allowlist d'extension, dotfiles refusés) ? */
function isEditableName(name: string): boolean {
  if (name.startsWith(".") && name !== ".gitignore") return false; // refuse .env & dotfiles
  if (name.toLowerCase() === "dockerfile") return true;
  return TEXT_EXT.test(name);
}

/**
 * Résout `rel` DANS la racine de façon symlink-safe.
 *  - opts.forWrite=false : le fichier doit exister, être un vrai fichier (pas symlink/dir),
 *    et son realpath rester dans la racine réelle.
 *  - opts.forWrite=true  : autorise la création ; l'ancêtre existant le plus proche doit
 *    realpath dans la racine (bloque un parent symlinké vers l'extérieur). La cible existante,
 *    si présente, ne doit pas être un symlink ni un dossier. Re-vérif après écriture (cf. writeSafe).
 * Renvoie le chemin absolu (lexical) à utiliser, ou null si refusé.
 */
function safePath(rel: string, opts: { forWrite: boolean }): string | null {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > 1024) return null;
  if (rel.includes("\0")) return null;
  const target = resolve(EDITOR_ROOT, rel);
  // Couche lexicale : bloque ../ et chemins absolus hors racine.
  if (target !== EDITOR_ROOT && !target.startsWith(EDITOR_ROOT + sep)) return null;
  if (target === EDITOR_ROOT) return null; // la racine elle-même n'est pas un fichier
  if (!isEditableName(basename(target))) return null;

  try {
    const root = realRoot();
    // lstat (NE suit PAS le symlink final, throwIfNoEntry:false) = oracle d'existence : il détecte
    // aussi les symlinks CASSÉS, qu'existsSync() (qui suit le lien) déclarerait "absents" — sinon
    // un dangling-symlink en feuille passerait pour un fichier à créer et writeFileSync suivrait
    // le lien hors racine AVANT la re-vérif post-écriture.
    const lst = lstatSync(target, { throwIfNoEntry: false });
    if (lst) {
      if (lst.isSymbolicLink()) return null; // refuse tout symlink-feuille (même cassé)
      if (!lst.isFile()) return null; // ni dossier, ni FIFO/socket
      const real = realpathSync(target);
      if (real !== root && !real.startsWith(root + sep)) return null;
      return target;
    }
    if (!opts.forWrite) return null; // lecture d'un chemin réellement absent

    // Création : plus proche ancêtre EXISTANT (oracle lstat), qui doit être un VRAI dossier.
    // Sinon "foo.ts/bar.ts" (ancêtre = fichier) ferait planter mkdir(foo.ts) en ENOTDIR.
    // La remontée est LEXICALE (sous EDITOR_ROOT, comme `target`) : comparer `anc`
    // à la racine réelle bloquait toute création en sous-dossier dès que
    // EDITOR_ROOT est un alias (macOS : /var → /private/var). Le contrôle de
    // sécurité reste le realpath de l'ancêtre trouvé, vérifié ci-dessous.
    let anc = dirname(target);
    let ast = lstatSync(anc, { throwIfNoEntry: false });
    while (!ast && anc.startsWith(EDITOR_ROOT + sep)) {
      anc = dirname(anc);
      ast = lstatSync(anc, { throwIfNoEntry: false });
    }
    if (!ast) return null;
    if (ast.isSymbolicLink() || !ast.isDirectory()) return null;
    const ancReal = realpathSync(anc);
    if (ancReal !== root && !ancReal.startsWith(root + sep)) return null;
    return target;
  } catch {
    return null; // toute erreur FS (course, perms) → refus net
  }
}

type TreeNode = { name: string; path: string; type: "file" | "dir"; children?: TreeNode[] };

function buildTree(dir: string, depth: number, budget: { n: number }): TreeNode[] {
  if (depth > MAX_TREE_DEPTH || budget.n >= MAX_TREE_ENTRIES) return [];
  const out: TreeNode[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const e of entries) {
    if (budget.n >= MAX_TREE_ENTRIES) break;
    if (e.isSymbolicLink()) continue; // n'expose / ne suit jamais un symlink
    if (e.name.startsWith(".") && e.name !== ".gitignore") continue;
    if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
    budget.n++;
    const abs = join(dir, e.name);
    const rel = relative(EDITOR_ROOT, abs);
    if (e.isDirectory()) {
      out.push({ name: e.name, path: rel, type: "dir", children: buildTree(abs, depth + 1, budget) });
    } else if (e.isFile()) {
      out.push({ name: e.name, path: rel, type: "file" });
    }
  }
  return out;
}

// Appelle le relais LLM de boby (claude) et collecte la réponse, PLAFONNÉE en taille + timeout.
// Aucun tool n'est passé (AskRequest = prompt/history/system seuls) → pas de WebFetch/SSRF.
// L'output LLM est untrusted : on ne fait que le renvoyer, l'utilisateur valide avant d'appliquer.
async function aiRewrite(filename: string, content: string, instruction: string): Promise<string> {
  const connector = getConnector(EDITOR_CONNECTOR);
  if (!connector) throw new Error(`connecteur ${EDITOR_CONNECTOR} indisponible`);
  const system =
    "Tu es l'assistant d'édition de code de boby. On te donne un fichier et une instruction. " +
    "Renvoie UNIQUEMENT le contenu COMPLET du fichier réécrit, sans aucune explication, sans bloc " +
    "markdown, sans ``` autour. Conserve le style et n'invente pas de dépendances.";
  const prompt =
    `Fichier: ${filename}\nInstruction: ${instruction}\n\n` +
    `--- CONTENU ACTUEL ---\n${content}\n--- FIN ---\n\n` +
    `Renvoie le fichier complet réécrit selon l'instruction.`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
  try {
    const handle = await connector.sendMessage({ prompt, history: [], system, signal: ctrl.signal });
    let acc = "";
    for await (const chunk of connector.fetchReply(handle)) {
      acc += chunk.delta;
      if (Buffer.byteLength(acc, "utf8") > MAX_FILE_BYTES) {
        acc = acc.slice(0, MAX_FILE_BYTES); // plafonne la sortie LLM (anti-DoS mémoire)
        break;
      }
    }
    // Filet : si le modèle a quand même entouré de ``` malgré la consigne, on dé-fence.
    const fence = acc.match(/^```[a-zA-Z0-9]*\n([\s\S]*?)\n```\s*$/);
    return fence ? fence[1] : acc;
  } finally {
    clearTimeout(timer);
  }
}

export function registerEditorRoutes(app: FastifyInstance): void {
  app.get("/api/editor/tree", async (_req: FastifyRequest, reply: FastifyReply) => {
    ensureWorkspace();
    const budget = { n: 0 };
    return reply.send({
      root: "editor-workspace",
      tree: buildTree(EDITOR_ROOT, 0, budget),
      truncated: budget.n >= MAX_TREE_ENTRIES,
    });
  });

  app.get("/api/editor/file", async (req: FastifyRequest, reply: FastifyReply) => {
    const rel = String((req.query as { path?: string })?.path ?? "");
    // forWrite:true ⇒ valide la FORME (lexical + extension + anti-symlink) sans exiger l'existence,
    // pour distinguer un chemin invalide (400) d'un fichier simplement absent (404).
    const target = safePath(rel, { forWrite: true });
    if (!target) return reply.code(400).send({ error: "chemin invalide" });
    if (!existsSync(target) || !statSync(target).isFile()) return reply.code(404).send({ error: "fichier introuvable" });
    if (statSync(target).size > MAX_FILE_BYTES) return reply.code(413).send({ error: "fichier trop gros (>1 Mo)" });
    const content = readFileSync(target, "utf8");
    return reply.send({ path: rel, content, base_revision: sha(content) });
  });

  app.post("/api/editor/file", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { path?: string; content?: string; base_revision?: string };
    if (typeof b.content !== "string") return reply.code(400).send({ error: "content requis" });
    if (Buffer.byteLength(b.content, "utf8") > MAX_FILE_BYTES) return reply.code(413).send({ error: "contenu trop gros (>1 Mo)" });
    const target = safePath(String(b.path ?? ""), { forWrite: true });
    if (!target) return reply.code(400).send({ error: "chemin invalide" });
    const editing = typeof b.base_revision === "string";
    try {
      // Une sauvegarde ouvre exclusivement un fichier existant. Une création est exclusive.
      if (!editing) mkdirSync(dirname(target), { recursive: true });
      const fd = openSync(target, editing ? "r+" : "wx");
      try {
        if (editing && sha(readFileSync(fd, "utf8")) !== b.base_revision) {
          return reply.code(409).send({ error: "Ce fichier a été modifié ailleurs depuis son ouverture." });
        }
        // La lecture a avancé le curseur. Écrire à des positions explicites sur le même fichier,
        // sans rouvrir le chemin et sans laisser la fin de l’ancienne version.
        const bytes = Buffer.from(b.content, "utf8");
        let offset = 0;
        while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset, offset);
        ftruncateSync(fd, bytes.length);
      } finally { closeSync(fd); }
      // Re-vérif post-écriture : un symlink créé entre-temps ne doit pas faire fuir hors racine.
      const root = realRoot();
      const real = realpathSync(target);
      if (real !== root && !real.startsWith(root + sep)) {
        rmSync(target, { force: true });
        req.log.error({ path: String(b.path) }, "editor: écriture rejetée (sortie de racine post-écriture)");
        return reply.code(400).send({ error: "chemin invalide" });
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return reply.code(409).send({ error: "Ce fichier existe déjà." });
      if (editing && code === "ENOENT") return reply.code(409).send({ error: "Ce fichier a été supprimé ou renommé." });
      req.log.error({ err: e, path: String(b.path) }, "editor: écriture échouée");
      return reply.code(400).send({ error: "chemin invalide" });
    }
    return reply.send({ ok: true, path: String(b.path), base_revision: sha(b.content) });
  });

  app.post("/api/editor/ai-edit", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { path?: string; content?: string; instruction?: string };
    const filename = String(b.path ?? "fichier");
    const content = String(b.content ?? "");
    const instruction = String(b.instruction ?? "").trim();
    if (!instruction) return reply.code(400).send({ error: "instruction requise" });
    if (instruction.length > MAX_INSTRUCTION_CHARS) return reply.code(413).send({ error: "instruction trop longue" });
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) return reply.code(413).send({ error: "fichier trop gros pour l'IA" });
    try {
      const edited = await aiRewrite(filename, content, instruction);
      return reply.send({ edited });
    } catch (e) {
      req.log.error({ err: e }, "editor ai-edit failed"); // détail loggé, pas renvoyé au client
      return reply.code(502).send({ error: "IA indisponible" });
    }
  });
}
