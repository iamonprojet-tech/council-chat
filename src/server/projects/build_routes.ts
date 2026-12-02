import type { FastifyInstance, FastifyReply } from "fastify";
import { getProject } from "../db.ts";
import { SandboxUnavailableError, WriteRefusedError } from "./guards.ts";
import { ProjectBuildCoordinator, BuildRefusedError, getProjectBuild, readBuildFile, readBuildZip, deleteBuildArtifact, listBuildArtifacts } from "./builds.ts";

export const STATIC_PREVIEW_CSP = "sandbox allow-same-origin; default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml",
  webp: "image/webp", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2",
};

function fail(reply: FastifyReply, error: unknown) {
  if (error instanceof SandboxUnavailableError) return reply.code(403).send({
    ok: false, code: "sandbox_unavailable", error: "L’espace isolé de construction est indisponible sur cet ordinateur.",
  });
  if (error instanceof WriteRefusedError) return reply.code(403).send({ ok: false, error: error.reason });
  if (error instanceof BuildRefusedError) return reply.code(error.statusCode).send({ ok: false, error: error.message });
  throw error;
}

/** Toutes les routes héritent de la session et de la garde d'origine de buildApp. */
export function registerProjectBuildRoutes(app: FastifyInstance, builds: ProjectBuildCoordinator): void {
  app.post<{ Params: { id: string }; Body: { requestKey: string } }>("/api/projects/:id/builds", {
    schema: { body: { type: "object", required: ["requestKey"], additionalProperties: false,
      properties: { requestKey: { type: "string", pattern: "^[a-f0-9-]{36}$" } } } },
  }, async (req, reply) => {
    try { return reply.code(202).send({ ok: true, build: builds.start(req.params.id, req.body.requestKey) }); }
    catch (error) { return fail(reply, error); }
  });
  app.get<{ Params: { id: string } }>("/api/projects/:id/builds/latest", async (req, reply) => {
    if (!getProject(req.params.id)) return reply.code(404).send({ ok: false, error: "Projet introuvable." });
    return { ok: true, build: getProjectBuild(req.params.id) };
  });
  app.get<{ Params: { id: string } }>("/api/projects/:id/builds/artifacts", async (req, reply) => {
    if (!getProject(req.params.id)) return reply.code(404).send({ ok: false, error: "Projet introuvable." });
    return { ok: true, artifacts: listBuildArtifacts(req.params.id) };
  });
  app.post<{ Params: { id: string; buildId: string } }>("/api/projects/:id/builds/:buildId/stop", async (req, reply) => {
    const build = builds.stop(req.params.id, req.params.buildId);
    if (!build) return reply.code(404).send({ ok: false, error: "Construction introuvable." });
    return { ok: true, build };
  });
  app.get<{ Params: { id: string; buildId: string } }>("/api/projects/:id/builds/:buildId/download", async (req, reply) => {
    const build = getProjectBuild(req.params.id, req.params.buildId);
    if (!build) return reply.code(404).send({ error: "Construction introuvable." });
    try {
      const archive = readBuildZip(build);
      return reply.header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff")
        .header("Content-Disposition", `attachment; filename="boby-site-${build.id}.zip"`)
        .type("application/zip").send(archive);
    } catch (error) { return fail(reply, error); }
  });
  app.delete<{ Params: { id: string; buildId: string } }>("/api/projects/:id/builds/:buildId/artifact", async (req, reply) => {
    const build = getProjectBuild(req.params.id, req.params.buildId);
    if (!build) return reply.code(404).send({ error: "Construction introuvable." });
    deleteBuildArtifact(build);
    return { ok: true, build: getProjectBuild(req.params.id, req.params.buildId) };
  });
  app.get<{ Params: { id: string; buildId: string; "*": string } }>("/api/projects/:id/builds/:buildId/preview/*", { config: { bobyStaticPreview: true } }, async (req, reply) => {
    const build = getProjectBuild(req.params.id, req.params.buildId);
    if (!build) return reply.code(404).send({ error: "Construction introuvable." });
    try {
      const file = readBuildFile(build, req.params["*"] || "index.html");
      if (!file) return reply.code(404).send({ error: "Fichier absent du résultat." });
      const extension = file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase();
      // Les scripts sont exportables, mais aucun contenu actif n'est exécuté sur l'origine Boby.
      return reply.header("Content-Security-Policy", STATIC_PREVIEW_CSP)
        .header("Referrer-Policy", "no-referrer").header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store").type(Object.hasOwn(MIME, extension) ? MIME[extension] : "text/plain; charset=utf-8").send(file.content);
    } catch (error) { return fail(reply, error); }
  });
}
