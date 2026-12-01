// Mise en ligne d'un site livré par une IA, sur le compte GitHub de l'utilisateur (GitHub Pages).
// Tous les sites vont dans un seul dépôt public, un dossier par site : l'adresse est
// https://<compte>.github.io/mes-sites-boby/<site>/. Rien ne part sans le clic de l'utilisateur dans boby ;
// l'outil `gh` déjà connecté sur la machine fait le travail, boby ne voit jamais le jeton.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { db, insertAuditEvent } from "./db.ts";
import { runCli, safeEnv, type CliResult } from "./connectors/process.ts";
import { readDeliveredPage } from "./conversation_files.ts";
import { readProject } from "./conversation_project.ts";
import { bundleProject } from "./project_bundle.ts";
import { redactText } from "./redact.ts";

export const SITES_REPO = "mes-sites-boby";
/** Nom sous lequel le projet d'une discussion garde son adresse (un fichier livré ne peut pas s'appeler ainsi : pas d'extension). */
const PROJECT_NAME = "projet";

db.exec("CREATE TABLE IF NOT EXISTS site_publications (conversation_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL, url TEXT NOT NULL, published_at TEXT NOT NULL, PRIMARY KEY (conversation_id, name))");

export type Gh = (args: string[], input?: string) => Promise<CliResult>;
const realGh: Gh = (args, input) => runCli("gh", args, { input, timeoutMs: 60_000, env: safeEnv({ exact: ["GH_HOST", "GH_CONFIG_DIR"] }) });

export class PublishError extends Error {}

/** Nom d'adresse tiré du titre de la page : « Pressing du Canal » → `pressing-du-canal`. */
export function siteSlug(html: string, fallback = "site"): string {
  const title = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(html)?.[1] ?? fallback;
  const slug = title.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
  return slug || fallback;
}

/** Publie (ou met à jour) `<slug>/index.html` et renvoie l'adresse publique. */
export async function publishSite(html: string, slug: string, gh: Gh = realGh): Promise<{ url: string; created: boolean }> {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/.test(slug)) throw new PublishError("Nom de site refusé.");
  const who = await gh(["api", "user", "-q", ".login"]).catch(() => null);
  const login = who?.code === 0 ? who.stdout.trim() : "";
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new PublishError("GitHub n'est pas connecté sur cet ordinateur. Ouvrez le Terminal, tapez « gh auth login », puis réessayez.");
  const repo = `repos/${login}/${SITES_REPO}`;
  if ((await gh(["api", repo, "-q", ".name"])).code !== 0) {
    const made = await gh(["repo", "create", SITES_REPO, "--public", "--add-readme", "--description", "Sites mis en ligne depuis boby"]);
    if (made.code !== 0) throw new PublishError("GitHub a refusé de créer l'espace des sites. Réessayez dans un instant.");
  }
  const path = `${repo}/contents/${slug}/index.html`;
  const before = await gh(["api", path, "-q", ".sha"]);
  const sha = before.code === 0 ? before.stdout.trim() : undefined;
  const put = await gh(["api", "-X", "PUT", path, "--input", "-"], JSON.stringify({ message: `Mise en ligne : ${slug}`, content: Buffer.from(html, "utf8").toString("base64"), ...(sha ? { sha } : {}) }));
  if (put.code !== 0) throw new PublishError("GitHub a refusé le fichier. Réessayez dans un instant.");
  // Pages : allumé une fois pour le dépôt, depuis sa branche par défaut.
  if ((await gh(["api", `${repo}/pages`, "-q", ".html_url"])).code !== 0) {
    const branch = (await gh(["api", repo, "-q", ".default_branch"])).stdout.trim() || "main";
    const on = await gh(["api", "-X", "POST", `${repo}/pages`, "--input", "-"], JSON.stringify({ source: { branch, path: "/" } }));
    if (on.code !== 0) throw new PublishError("Le site est envoyé, mais GitHub a refusé d'activer son adresse publique. Réessayez dans un instant.");
  }
  return { url: `https://${login.toLowerCase()}.github.io/${SITES_REPO}/${slug}/`, created: !sha };
}

interface Publication { conversation_id: string; name: string; slug: string; url: string; published_at: string }
const publicationOf = (conversationId: string, name: string): Publication | undefined =>
  db.prepare("SELECT * FROM site_publications WHERE conversation_id = ? AND name = ?").get(conversationId, name) as unknown as Publication | undefined;

/** Routes sous la session et la garde d'origine de l'application, comme les fichiers de discussion. */
export function registerSitePublishRoutes(app: FastifyInstance, opts: { isAuthed?: (req: FastifyRequest) => Promise<boolean> | boolean; gh?: Gh } = {}): void {
  const gh = opts.gh ?? realGh;
  const allowed = async (req: FastifyRequest): Promise<boolean> => (opts.isAuthed ? await opts.isAuthed(req) : true);
  app.get("/api/conversations/:id/files/:fileId/publication", async (req, reply) => {
    if (!(await allowed(req))) return reply.code(401).send({ ok: false, error: "unauthorized" });
    const { id, fileId } = req.params as { id: string; fileId: string };
    const page = await readDeliveredPage(id, fileId);
    if (!page) return reply.code(404).send({ ok: false, error: "Page introuvable" });
    const p = publicationOf(id, page.name);
    return { ok: true, url: p?.url ?? null, published_at: p?.published_at ?? null };
  });
  // Projet de plusieurs fichiers : mis en ligne assemblé en une page, sous le nom réservé « projet ».
  app.get("/api/conversations/:id/project/publication", async (req, reply) => {
    if (!(await allowed(req))) return reply.code(401).send({ ok: false, error: "unauthorized" });
    const p = publicationOf((req.params as { id: string }).id, PROJECT_NAME);
    return { ok: true, url: p?.url ?? null, published_at: p?.published_at ?? null };
  });
  app.post("/api/conversations/:id/project/publish", async (req, reply) => {
    if (!(await allowed(req))) return reply.code(401).send({ ok: false, error: "unauthorized" });
    const { id } = req.params as { id: string };
    if ((req.body as { confirm?: unknown } | null)?.confirm !== true) return reply.code(400).send({ ok: false, error: "Confirmation manquante." });
    const html = bundleProject(readProject(id));
    if (!html) return reply.code(404).send({ ok: false, error: "Ce projet n'a pas de page à mettre en ligne." });
    return send(reply, id, PROJECT_NAME, html);
  });
  app.post("/api/conversations/:id/files/:fileId/publish", async (req, reply) => {
    if (!(await allowed(req))) return reply.code(401).send({ ok: false, error: "unauthorized" });
    const { id, fileId } = req.params as { id: string; fileId: string };
    // Publier rend la page publique : le clic de confirmation de l'écran est exigé dans la demande.
    if ((req.body as { confirm?: unknown } | null)?.confirm !== true) return reply.code(400).send({ ok: false, error: "Confirmation manquante." });
    const page = await readDeliveredPage(id, fileId);
    if (!page) return reply.code(404).send({ ok: false, error: "Page introuvable" });
    return send(reply, id, page.name, page.html);
  });
  async function send(reply: FastifyReply, id: string, name: string, html: string) {
    const page = { name, html };
    if (redactText(page.html) !== page.html) return reply.code(400).send({ ok: false, error: "Cette page contient quelque chose qui ressemble à un mot de passe ou à une clé : elle n'est pas mise en ligne. Demandez à l'IA de le retirer." });
    const known = publicationOf(id, page.name);
    const slug = known?.slug ?? `${siteSlug(page.html)}-${id.replace(/[^a-z0-9]/gi, "").slice(0, 4).toLowerCase()}`;
    try {
      const done = await publishSite(page.html, slug, gh);
      const at = new Date().toISOString();
      db.prepare("INSERT INTO site_publications (conversation_id, name, slug, url, published_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(conversation_id, name) DO UPDATE SET url = excluded.url, published_at = excluded.published_at").run(id, page.name, slug, done.url, at);
      insertAuditEvent("site.published", "user", { conversation_id: id, slug, created: done.created });
      return { ok: true, url: done.url, created: done.created, published_at: at };
    } catch (e) {
      if (e instanceof PublishError) return reply.code(502).send({ ok: false, error: e.message });
      return reply.code(502).send({ ok: false, error: "La mise en ligne a échoué. Vérifiez votre connexion Internet et réessayez." });
    }
  }
}
