import { randomUUID, createHash } from "node:crypto";
import { db, getProject, insertAuditEvent, beginAuditJsonlBuffering, flushAuditJsonlBuffer, discardAuditJsonlBuffer } from "../db.ts";
import { log } from "../logger.ts";
import { runProjectCommand, ALLOWLIST_KEYS, type RunCommandInput, type RunCommandResult } from "./commands.ts";
import { assertWriteAllowed } from "./guards.ts";
import { artifactDigest, staticArtifactZip, type StaticArtifact, type StaticFile } from "./static_artifact.ts";

export type BuildStatus = "running" | "stopping" | "succeeded" | "failed" | "cancelled" | "interrupted" | "unconfirmed";
export interface ProjectBuild {
  id: string; project_id: string; request_key: string; status: BuildStatus;
  created_at: string; finished_at: string | null; stdout: string; stderr: string;
  error: string | null; exit_code: number | null; timed_out: number; truncated: number;
  source_identity: string | null; manifest_sha256: string | null; artifact_bytes: number;
}

export class BuildRefusedError extends Error {
  statusCode = 409;
}

export function initProjectBuildStore(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_builds (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      request_key TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT,
      stdout TEXT NOT NULL DEFAULT '', stderr TEXT NOT NULL DEFAULT '', error TEXT,
      exit_code INTEGER, timed_out INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0,
      source_identity TEXT, manifest_sha256 TEXT, artifact_bytes INTEGER NOT NULL DEFAULT 0,
      UNIQUE(project_id, request_key)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS project_builds_active ON project_builds((1))
      WHERE status IN ('running', 'stopping');
    CREATE TABLE IF NOT EXISTS project_build_files (
      build_id TEXT NOT NULL REFERENCES project_builds(id) ON DELETE CASCADE,
      path TEXT NOT NULL, sha256 TEXT NOT NULL, content BLOB NOT NULL,
      PRIMARY KEY(build_id, path)
    );
  `);
}

/** Appelé au boot après verrou runtime ; ne relance aucun effet abandonné. */
export function interruptPreviousBuilds(): void {
  db.prepare(`UPDATE project_builds SET status='interrupted', finished_at=?,
    error='Serveur redémarré : construction interrompue, aucun résultat validé.'
    WHERE status IN ('running','stopping')`).run(new Date().toISOString());
}

export function getProjectBuild(projectId: string, buildId?: string): ProjectBuild | null {
  const row = buildId
    ? db.prepare("SELECT * FROM project_builds WHERE project_id=? AND id=?").get(projectId, buildId)
    : db.prepare("SELECT * FROM project_builds WHERE project_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(projectId);
  return row as unknown as ProjectBuild ?? null;
}

function filesForBuild(build: ProjectBuild): StaticArtifact {
  if (build.status !== "succeeded" || !build.manifest_sha256) throw new BuildRefusedError("Aucun résultat conservé pour cette construction.");
  const rows = db.prepare("SELECT path, sha256, content FROM project_build_files WHERE build_id=? ORDER BY path").all(build.id);
  const files = rows.map((row) => ({ path: String(row.path), sha256: String(row.sha256), content: Buffer.from(row.content as Uint8Array) }));
  const artifact = { files, bytes: build.artifact_bytes, manifestSha256: build.manifest_sha256 };
  if (artifactDigest(files) !== artifact.manifestSha256) throw new Error("Manifeste de construction incohérent.");
  return artifact;
}

export function readBuildFile(build: ProjectBuild, path: string): StaticFile | null {
  if (build.status !== "succeeded" || !build.manifest_sha256) throw new BuildRefusedError("Aucun résultat conservé pour cette construction.");
  const metadata = db.prepare("SELECT path, sha256, length(content) AS bytes FROM project_build_files WHERE build_id=? ORDER BY path").all(build.id);
  if (createHash("sha256").update(JSON.stringify(metadata)).digest("hex") !== build.manifest_sha256) throw new Error("Manifeste de construction incohérent.");
  const row = db.prepare("SELECT sha256,content FROM project_build_files WHERE build_id=? AND path=?").get(build.id, path);
  if (!row) return null;
  const file = { path, sha256: String(row.sha256), content: Buffer.from(row.content as Uint8Array) };
  if (createHash("sha256").update(file.content).digest("hex") !== file.sha256) throw new Error("Résultat de construction altéré.");
  return file;
}

export function listBuildArtifacts(projectId: string): Array<Pick<ProjectBuild, "id" | "created_at" | "artifact_bytes">> {
  return db.prepare("SELECT id,created_at,artifact_bytes FROM project_builds WHERE project_id=? AND manifest_sha256 IS NOT NULL ORDER BY created_at DESC, rowid DESC")
    .all(projectId) as unknown as Array<Pick<ProjectBuild, "id" | "created_at" | "artifact_bytes">>;
}

export function readBuildZip(build: ProjectBuild): Buffer { return staticArtifactZip(filesForBuild(build)); }

export function deleteBuildArtifact(build: ProjectBuild): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM project_build_files WHERE build_id=?").run(build.id);
    db.prepare("UPDATE project_builds SET manifest_sha256=NULL, artifact_bytes=0 WHERE id=?").run(build.id);
    db.exec("COMMIT");
  } catch (error) { if (db.isTransaction) db.exec("ROLLBACK"); throw error; }
}

/** Réserve avant tout await ; une requête répétée retrouve son résultat, même après redémarrage. */
export class ProjectBuildCoordinator {
  private accepting = true;
  private cancelAllowed = true;
  private active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private drainError: unknown = null;
  private runner: (input: RunCommandInput) => Promise<RunCommandResult>;
  constructor(runner = runProjectCommand) { initProjectBuildStore(); this.runner = runner; }

  get activeCount(): number { return this.active.size; }

  start(projectId: string, requestKey: string): ProjectBuild {
    if (!/^[a-f0-9-]{36}$/.test(requestKey)) throw new BuildRefusedError("Clé de construction invalide.");
    const existing = db.prepare("SELECT * FROM project_builds WHERE project_id=? AND request_key=?").get(projectId, requestKey);
    if (existing) return existing as unknown as ProjectBuild;
    if (!this.accepting) throw new BuildRefusedError("Boby s'arrête ; aucune nouvelle construction acceptée.");
    const project = getProject(projectId);
    if (!project || project.archived_at) throw new BuildRefusedError("Projet actif introuvable.");
    if (["planning", "building"].includes(project.status) || (project.template_id === "web-vitrine" && project.status !== "completed")) throw new BuildRefusedError("La préparation du projet doit être terminée.");
    assertWriteAllowed({ project, commandKey: "npm.build", allowlist: ALLOWLIST_KEYS });
    if (db.prepare("SELECT id FROM project_builds WHERE status IN ('running','stopping')").get()) {
      throw new BuildRefusedError("Une construction est déjà en cours. Attendez sa fin ou arrêtez-la.");
    }
    const id = randomUUID();
    db.prepare("INSERT INTO project_builds (id,project_id,request_key,status,created_at) VALUES (?,?,?,'running',?)")
      .run(id, projectId, requestKey, new Date().toISOString());
    const controller = new AbortController();
    // Le microtask ne commence qu'après insertion dans active et retour de la réservation.
    const done = Promise.resolve().then(async () => {
      try { await this.execute(project, id, controller); }
      catch (error) {
        this.drainError = error;
        log("error", { msg: "project build persistence failure", buildId: id, error: String(error) });
      } finally { this.active.delete(id); }
    });
    this.active.set(id, { controller, done });
    return getProjectBuild(projectId, id)!;
  }

  private async execute(project: NonNullable<ReturnType<typeof getProject>>, id: string, controller: AbortController): Promise<void> {
    const append = (stream: "stdout" | "stderr", chunk: string): void => {
      // Flux bornés par le runner ; noms de colonnes constants, jamais fournis par le client.
      const sql = stream === "stdout"
        ? "UPDATE project_builds SET stdout=stdout||? WHERE id=?"
        : "UPDATE project_builds SET stderr=stderr||? WHERE id=?";
      db.prepare(sql).run(chunk, id);
    };
    try {
      const result = await this.runner({ project, commandKey: "npm.build", timeoutMs: 60_000,
        signal: controller.signal, verificationInput: true, staticArtifact: true,
        onStdout: (chunk) => append("stdout", chunk), onStderr: (chunk) => append("stderr", chunk) });
      const cancelled = result.cancelled || controller.signal.aborted;
      const status: BuildStatus = cancelled ? "cancelled" : result.ok && result.staticArtifact ? "succeeded" : "failed";
      beginAuditJsonlBuffering();
      let transaction = false;
      let committed = false;
      try {
        db.exec("BEGIN IMMEDIATE"); transaction = true;
        const artifact = status === "succeeded" ? result.staticArtifact! : null;
        if (artifact) {
          // Validation des octets et du manifeste avant publication transactionnelle.
          staticArtifactZip(artifact);
          const storage = db.prepare("SELECT COALESCE(SUM(artifact_bytes),0) AS total, COUNT(manifest_sha256) AS count FROM project_builds").get()!;
          if (Number(storage.total) + artifact.bytes > 256 * 1024 * 1024 || Number(storage.count) >= 256) throw new Error("Stockage des résultats plein : supprimez un ancien export avant de reconstruire.");
          const insert = db.prepare("INSERT INTO project_build_files(build_id,path,sha256,content) VALUES (?,?,?,?)");
          for (const file of artifact.files) insert.run(id, file.path, file.sha256, file.content);
        }
        const error = status === "failed" ? result.timedOut ? "Délai de construction dépassé." : "Construction échouée ; consultez le journal." : null;
        db.prepare(`UPDATE project_builds SET status=?, finished_at=?, stdout=?, stderr=?, exit_code=?,
          timed_out=?, truncated=?, source_identity=?, manifest_sha256=?, artifact_bytes=?, error=?
          WHERE id=? AND status IN ('running','stopping')`).run(status, new Date().toISOString(), result.stdout, result.stderr,
          result.exitCode, Number(result.timedOut), Number(result.stdoutTruncated || result.stderrTruncated),
          result.contentIdentity ?? null, artifact?.manifestSha256 ?? null, artifact?.bytes ?? 0, error, id);
        insertAuditEvent("project.build.finished", "user", { projectId: project.id, buildId: id, status });
        db.exec("COMMIT"); committed = true;
        flushAuditJsonlBuffer();
      } catch (error) {
        if (transaction && !committed && db.isTransaction) db.exec("ROLLBACK");
        throw error;
      } finally { if (!committed) discardAuditJsonlBuffer(); }
    } catch (error) {
      db.prepare(`UPDATE project_builds SET status='unconfirmed', finished_at=?, error=?
        WHERE id=? AND status IN ('running','stopping')`).run(new Date().toISOString(),
        `Construction non validée : ${String(error instanceof Error ? error.message : error).slice(0, 1500)}`, id);
    }
  }

  stop(projectId: string, id: string): ProjectBuild | null {
    const build = getProjectBuild(projectId, id);
    const active = this.active.get(id);
    if (!build || !active) return build;
    try { db.prepare("UPDATE project_builds SET status='stopping' WHERE id=? AND status='running'").run(id); }
    finally { active.controller.abort(); }
    return getProjectBuild(projectId, id);
  }

  closeAdmissions(cancel = true): void {
    this.accepting = false;
    if (this.cancelAllowed) {
      this.cancelAllowed = cancel;
    }
    if (this.cancelAllowed) for (const [id, active] of this.active) {
      try { db.prepare("UPDATE project_builds SET status='stopping' WHERE id=? AND status='running'").run(id); }
      catch (error) { this.drainError = error; }
      finally {
        try { active.controller.abort(); } catch (error) { this.drainError = error; }
      }
    }
  }

  async drain(): Promise<void> {
    await Promise.all([...this.active.values()].map((run) => run.done));
    if (this.drainError) throw this.drainError;
  }

  async close(): Promise<void> { this.closeAdmissions(); await this.drain(); }
}
