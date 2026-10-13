// Contrats de persistance et d'API : runner et garde simulés, aucune commande Docker.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync, existsSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, mock, test } from "node:test";
import Fastify from "fastify";
import type { RunCommandInput, RunCommandResult } from "./commands.ts";

if (typeof mock.module !== "function") {
  test("contrats de construction dans un processus aux dépendances simulées", () => {
    const child = spawnSync(process.execPath, ["--experimental-test-module-mocks", "--test", "--test-reporter=tap", import.meta.filename], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
      encoding: "utf8", timeout: 15000,
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.match(child.stdout, /# fail 0\b/); assert.match(child.stdout, /# skipped 0\b/);
  });
} else {
  const root = mkdtempSync(join(tmpdir(), "boby-build-contract-"));
  process.env.BOBY_DATA_ROOT = root; process.env.BOBY_DB_PATH = join(root, "db.sqlite"); process.env.NODE_ENV = "test";
  process.env.BOBY_AUDIT_JSONL_PATH = join(root, "audit.jsonl");
  const guards = await import("./guards.ts");
  let refused = false;
  mock.module("./guards.ts", { namedExports: { ...guards,
    assertWriteAllowed: () => { if (refused) throw new guards.WriteRefusedError("sandbox indisponible"); return { repoPathCanonical: root }; },
  } });
  const { db, createProject, updateProject, insertAuditEvent, verifyAuditChain } = await import("../db.ts");
  const { ProjectBuildCoordinator, BuildRefusedError, getProjectBuild, interruptPreviousBuilds, readBuildFile, readBuildZip, listBuildArtifacts, deleteBuildArtifact } = await import("./builds.ts");
  const { registerProjectBuildRoutes } = await import("./build_routes.ts");
  const { artifactDigest } = await import("./static_artifact.ts");
  after(() => { mock.restoreAll(); db.close(); rmSync(root, { recursive: true, force: true }); });
  const project = () => createProject("Site de test", root, undefined, randomUUID(), root);
  const result = (extra: Partial<RunCommandResult> = {}): RunCommandResult => ({ ok: true, commandKey: "npm.build", exitCode: 0, signal: null,
    timedOut: false, stdout: "journal", stderr: "", stdoutTruncated: false, stderrTruncated: false, durationMs: 1,
    contentIdentity: "a".repeat(64), ...extra });
  const artifact = () => {
    const files = ["index.html", "styles.css", "script.js", "inconnu.custom", "inconnu.constructor", "inconnu.__proto__", "\uE000.css", "😀.css"].map((path) => {
      const content = Buffer.from(path === "index.html" ? "<h1>Résultat</h1><script>parent.pwned=true</script>" : "body{color:green}");
      return { path, content, sha256: createHash("sha256").update(content).digest("hex") };
    }).sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    return { files, bytes: files.reduce((n, f) => n + f.content.length, 0), manifestSha256: artifactDigest(files) };
  };

  test("réservation durable, journal progressif, double requête et export Unicode conservé", async () => {
    const p = project(); let calls = 0; let finish!: (value: RunCommandResult) => void;
    const coordinator = new ProjectBuildCoordinator(async (input) => {
      calls++; assert.equal(input.commandKey, "npm.build"); assert.equal(input.verificationInput, true); assert.equal(input.staticArtifact, true);
      input.onStdout!("en cours"); input.onStderr!("diagnostic");
      return await new Promise((resolve) => { finish = resolve; });
    });
    const key = randomUUID(); const build = coordinator.start(p.id, key);
    assert.equal(getProjectBuild(p.id)!.id, build.id); assert.equal(coordinator.activeCount, 1);
    assert.equal(coordinator.start(p.id, key).id, build.id);
    await Promise.resolve(); assert.equal(calls, 1); assert.equal(getProjectBuild(p.id)!.stdout, "en cours");
    assert.throws(() => coordinator.start(project().id, randomUUID()), /déjà en cours/);
    finish(result({ staticArtifact: artifact() })); await coordinator.drain();
    const saved = getProjectBuild(p.id)!; assert.equal(saved.status, "succeeded"); assert.equal(saved.source_identity, "a".repeat(64));
    assert.equal(coordinator.activeCount, 0); assert.ok(readBuildFile(saved, "😀.css")); assert.ok(readBuildZip(saved).length > 100);
    assert.equal(readBuildFile(saved, "../db.sqlite"), null); assert.equal(getProjectBuild(project().id, saved.id), null);
    const replacement = new ProjectBuildCoordinator(async () => { throw new Error("ne doit pas relancer"); });
    assert.equal(replacement.start(p.id, key).id, saved.id); await replacement.close();
    assert.equal(listBuildArtifacts(p.id)[0].id, saved.id);
    db.prepare("UPDATE project_build_files SET content=? WHERE build_id=? AND path=?").run(Buffer.from("x"), saved.id, "styles.css");
    assert.throws(() => readBuildFile(saved, "styles.css"), /Manifeste/);
    assert.throws(() => readBuildZip(saved), /Manifeste/);
    deleteBuildArtifact(saved); assert.deepEqual(listBuildArtifacts(p.id), []);
    assert.throws(() => readBuildZip(getProjectBuild(p.id)!), /Aucun résultat/);
    await coordinator.close();
  });

  test("un contenu corrompu de même taille est refusé par son empreinte", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    coordinator.start(p.id, randomUUID()); await coordinator.drain();
    const saved = getProjectBuild(p.id)!; const original = readBuildFile(saved, "styles.css")!.content;
    const changed = Buffer.from(original); changed[0] ^= 1;
    db.prepare("UPDATE project_build_files SET content=? WHERE build_id=? AND path='styles.css'").run(changed, saved.id);
    try { assert.throws(() => readBuildFile(saved, "styles.css"), /altéré/); }
    finally { db.prepare("UPDATE project_build_files SET content=? WHERE build_id=? AND path='styles.css'").run(original, saved.id); }
    assert.deepEqual(readBuildFile(saved, "styles.css")!.content, original); await coordinator.close();
  });

  test("une suppression interrompue conserve les fichiers, le manifeste et le ZIP", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    coordinator.start(p.id, randomUUID()); await coordinator.drain();
    const saved = getProjectBuild(p.id)!; const zip = readBuildZip(saved);
    db.exec("CREATE TEMP TRIGGER reject_build_delete BEFORE UPDATE OF manifest_sha256 ON project_builds WHEN NEW.manifest_sha256 IS NULL BEGIN SELECT RAISE(ABORT,'suppression interrompue'); END");
    try {
      assert.throws(() => deleteBuildArtifact(saved), /suppression interrompue/);
      assert.deepEqual(getProjectBuild(p.id), saved); assert.deepEqual(readBuildZip(getProjectBuild(p.id)!), zip);
    } finally { db.exec("DROP TRIGGER reject_build_delete"); await coordinator.close(); }
  });

  test("une annulation SQLite automatique conserve sa cause et les exports", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    coordinator.start(p.id, randomUUID()); await coordinator.drain();
    const saved = getProjectBuild(p.id)!; const zip = readBuildZip(saved);
    db.exec("CREATE TEMP TRIGGER rollback_build_delete BEFORE UPDATE OF manifest_sha256 ON project_builds WHEN NEW.manifest_sha256 IS NULL BEGIN SELECT RAISE(ROLLBACK,'cause suppression initiale'); END");
    try {
      assert.throws(() => deleteBuildArtifact(saved), /cause suppression initiale/);
      assert.deepEqual(getProjectBuild(p.id), saved); assert.deepEqual(readBuildZip(getProjectBuild(p.id)!), zip);
    } finally { db.exec("DROP TRIGGER rollback_build_delete"); await coordinator.close(); }
    db.exec("BEGIN IMMEDIATE");
    try {
      assert.throws(() => deleteBuildArtifact(saved), /within a transaction/);
      assert.equal(db.isTransaction, true, "la transaction appelante ne doit pas être annulée");
    } finally { db.exec("ROLLBACK"); }
  });

  test("annulation SQLite avant COMMIT : diagnostic initial, aucun export ni audit fantôme", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    insertAuditEvent("project.build.test_rollback_warmup", "test", {});
    const previous = readFileSync(join(root, "audit.jsonl"), "utf8");
    db.exec("CREATE TEMP TRIGGER rollback_build_audit BEFORE INSERT ON audit_events WHEN NEW.kind='project.build.finished' BEGIN SELECT RAISE(ROLLBACK,'cause audit initiale'); END");
    try {
      coordinator.start(p.id, randomUUID()); await coordinator.drain();
      const saved = getProjectBuild(p.id)!;
      assert.equal(saved.status, "unconfirmed"); assert.match(saved.error!, /cause audit initiale/);
      assert.deepEqual(listBuildArtifacts(p.id), []); assert.equal(readFileSync(join(root, "audit.jsonl"), "utf8"), previous);
    } finally { db.exec("DROP TRIGGER rollback_build_audit"); await coordinator.close(); }
  });

  test("panne réelle du miroir après COMMIT : résultat conservé et tampon libéré", async () => {
    insertAuditEvent("project.build.test_mirror_warmup", "test", {});
    const mirror = join(root, "audit.jsonl"), backup = join(root, "audit.saved");
    renameSync(mirror, backup); mkdirSync(mirror);
    try {
      for (let i = 0; i < 2; i++) {
        const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
        try {
          coordinator.start(p.id, randomUUID()); await coordinator.drain();
          const saved = getProjectBuild(p.id)!; assert.equal(saved.status, "succeeded"); assert.ok(readBuildZip(saved).length > 100);
          assert.equal(db.prepare("SELECT count(*) n FROM audit_events WHERE kind='project.build.finished' AND json_extract(payload_json,'$.buildId')=?").get(saved.id)!.n, 1);
        } finally { await coordinator.close(); }
      }
    } finally { rmSync(mirror, { recursive: true }); renameSync(backup, mirror); }
    insertAuditEvent("project.build.test_mirror_recovered", "test", {});
    assert.match(readFileSync(mirror, "utf8"), /project.build.test_mirror_recovered/);
    assert.equal(verifyAuditChain().ok, true);
  });

  test("une panne SQL persistante libère le coordinateur mais fait échouer son drain", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => {
      db.exec("PRAGMA query_only=ON"); return result({ staticArtifact: artifact() });
    });
    const reserved = coordinator.start(p.id, randomUUID());
    try { await assert.rejects(coordinator.drain(), /readonly/); assert.equal(coordinator.activeCount, 0); }
    finally { db.exec("PRAGMA query_only=OFF"); }
    assert.equal(getProjectBuild(p.id)!.status, "running", "aucun état final fabriqué après échec de persistance");
    assert.equal(getProjectBuild(p.id)!.id, reserved.id); assert.deepEqual(listBuildArtifacts(p.id), []);
    await assert.rejects(coordinator.close(), /readonly/);
    interruptPreviousBuilds(); assert.equal(getProjectBuild(p.id)!.status, "interrupted");
  });

  test("refus avant lancement : garde, projet, préparation, fermeture et panne SQL", async () => {
    let calls = 0; const coordinator = new ProjectBuildCoordinator(async () => { calls++; return result(); });
    const p = project();
    assert.throws(() => coordinator.start(p.id, "bad"), BuildRefusedError);
    assert.throws(() => coordinator.start("absent", randomUUID()), /introuvable/);
    updateProject(p.id, { status: "building" }); assert.throws(() => coordinator.start(p.id, randomUUID()), /préparation/);
    updateProject(p.id, { status: "idle" }); refused = true;
    assert.throws(() => coordinator.start(p.id, randomUUID()), /indisponible/); refused = false;
    db.exec("PRAGMA query_only=ON");
    try { assert.throws(() => coordinator.start(p.id, randomUUID()), /readonly/); } finally { db.exec("PRAGMA query_only=OFF"); }
    assert.equal(coordinator.activeCount, 0); assert.equal(calls, 0);
    await coordinator.close(); assert.throws(() => coordinator.start(p.id, randomUUID()), /s'arrête/);
  });

  test("un site natif en échec ne réserve rien, une préparation terminée autorise la construction", async () => {
    const p = project(); let calls = 0;
    const coordinator = new ProjectBuildCoordinator(async () => { calls++; return result({ staticArtifact: artifact() }); });
    updateProject(p.id, { template_id: "web-vitrine", status: "failed" });
    const before = db.prepare("SELECT COUNT(*) AS n FROM project_builds").get()!.n;
    assert.throws(() => coordinator.start(p.id, randomUUID()), /préparation/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_builds").get()!.n, before);
    assert.equal(calls, 0); assert.equal(coordinator.activeCount, 0);
    updateProject(p.id, { status: "completed" });
    coordinator.start(p.id, randomUUID()); await coordinator.drain();
    assert.equal(calls, 1); assert.equal(getProjectBuild(p.id)!.status, "succeeded");
    await coordinator.close();
  });

  test("arrêt ciblé reste stopping jusqu'au retour du runner, même exit zéro", async () => {
    const p = project(); let input!: RunCommandInput; let finish!: (value: RunCommandResult) => void;
    const coordinator = new ProjectBuildCoordinator(async (value) => { input = value; return await new Promise((resolve) => { finish = resolve; }); });
    const first = coordinator.start(p.id, randomUUID()); await Promise.resolve();
    assert.equal(coordinator.stop(project().id, first.id), null); assert.equal(input.signal!.aborted, false);
    assert.equal(coordinator.stop(p.id, first.id)!.status, "stopping"); assert.equal(input.signal!.aborted, true);
    assert.equal(coordinator.activeCount, 1); assert.throws(() => readBuildZip(getProjectBuild(p.id)!), /Aucun/);
    finish(result({ staticArtifact: artifact() })); await coordinator.drain();
    assert.equal(getProjectBuild(p.id)!.status, "cancelled"); assert.equal(listBuildArtifacts(p.id).length, 0);
    assert.equal(coordinator.stop(p.id, first.id)!.status, "cancelled");
    await coordinator.close();
  });

  test("erreur, timeout, observation incomplète et quota ne publient pas de résultat partiel", async () => {
    for (const scenario of ["error", "error-string", "timeout", "missing", "quota"]) {
      const p = project();
      const coordinator = new ProjectBuildCoordinator(async () => {
        if (scenario === "error") throw new Error("extinction inconnue");
        if (scenario === "error-string") throw "rejet du runner " + "x".repeat(2000);
        if (scenario === "timeout") return result({ ok: false, timedOut: true, stdoutTruncated: true });
        if (scenario === "missing") return result({ contentIdentity: undefined });
        db.prepare("UPDATE project_builds SET artifact_bytes=? WHERE project_id=?").run(256 * 1024 * 1024, p.id);
        return result({ staticArtifact: artifact() });
      });
      coordinator.start(p.id, randomUUID()); await coordinator.drain();
      const saved = getProjectBuild(p.id)!;
      assert.equal(saved.status, scenario.startsWith("error") || scenario === "quota" ? "unconfirmed" : "failed");
      assert.equal(saved.manifest_sha256, null); assert.equal(listBuildArtifacts(p.id).length, 0);
      if (scenario === "timeout") { assert.match(saved.error!, /Délai/); assert.equal(saved.truncated, 1); }
      if (scenario === "missing") assert.equal(saved.source_identity, null);
      if (scenario === "error-string") assert.equal(saved.error, "Construction non validée : " + ("rejet du runner " + "x".repeat(2000)).slice(0, 1500));
      assert.equal(coordinator.activeCount, 0);
      if (scenario === "quota") { assert.match(saved.error!, /Stockage/); db.prepare("UPDATE project_builds SET artifact_bytes=0 WHERE id=?").run(saved.id); }
      await coordinator.close();
    }
  });

  test("échec de l'audit final : aucun export publié et aucune ligne fantôme", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    const mirror = join(root, "audit.jsonl");
    const previous = existsSync(mirror) ? readFileSync(mirror, "utf8") : "";
    db.exec(`CREATE TEMP TRIGGER reject_build_audit BEFORE INSERT ON audit_events
      WHEN NEW.kind='project.build.finished' BEGIN SELECT RAISE(ABORT,'audit indisponible'); END`);
    try {
      coordinator.start(p.id, randomUUID()); await coordinator.drain();
      const saved = getProjectBuild(p.id)!;
      assert.equal(saved.status, "unconfirmed"); assert.match(saved.error!, /audit indisponible/);
      assert.deepEqual(listBuildArtifacts(p.id), []);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_build_files WHERE build_id=?").get(saved.id)!.n, 0);
      assert.throws(() => readBuildZip(saved), /Aucun résultat/);
      assert.equal(existsSync(mirror) ? readFileSync(mirror, "utf8") : "", previous);
    } finally { db.exec("DROP TRIGGER reject_build_audit"); await coordinator.close(); }
    insertAuditEvent("project.build.test_recovered", "test", {});
    assert.equal(verifyAuditChain().ok, true);
    assert.match(readFileSync(mirror, "utf8"), /project.build.test_recovered/);
  });

  test("COMMIT refusé après audit : rollback SQL et miroir sans ligne fantôme", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    const mirror = join(root, "audit.jsonl"); const previous = existsSync(mirror) ? readFileSync(mirror, "utf8") : "";
    db.exec(`CREATE TABLE build_audit_parent(id INTEGER PRIMARY KEY);
      CREATE TABLE build_audit_child(id INTEGER REFERENCES build_audit_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TEMP TRIGGER reject_build_commit AFTER INSERT ON audit_events
      WHEN NEW.kind='project.build.finished' BEGIN INSERT INTO build_audit_child VALUES(99); END`);
    try {
      coordinator.start(p.id, randomUUID()); await coordinator.drain();
      const saved = getProjectBuild(p.id)!;
      assert.equal(saved.status, "unconfirmed"); assert.match(saved.error!, /FOREIGN KEY/);
      assert.deepEqual(listBuildArtifacts(p.id), []);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_build_files WHERE build_id=?").get(saved.id)!.n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE json_extract(payload_json,'$.buildId')=?").get(saved.id)!.n, 0);
      assert.equal(existsSync(mirror) ? readFileSync(mirror, "utf8") : "", previous);
    } finally {
      db.exec("DROP TRIGGER reject_build_commit; DROP TABLE build_audit_child; DROP TABLE build_audit_parent"); await coordinator.close();
    }
    insertAuditEvent("project.build.test_commit_recovered", "test", {});
    assert.equal(verifyAuditChain().ok, true);
    assert.match(readFileSync(mirror, "utf8"), /project.build.test_commit_recovered/);
  });

  test("reprise au boot : interruption explicite, aucune relance", () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator();
    const id = randomUUID(); db.prepare("INSERT INTO project_builds(id,project_id,request_key,status,created_at) VALUES(?,?,?,'stopping',?)").run(id, p.id, randomUUID(), new Date().toISOString());
    interruptPreviousBuilds(); assert.equal(getProjectBuild(p.id)!.status, "interrupted"); assert.equal(coordinator.activeCount, 0);
  });

  test("fermeture annule malgré une panne SQL et son drain signale cette panne", async () => {
    const p = project(); let input!: RunCommandInput; let finish!: (value: RunCommandResult) => void;
    const coordinator = new ProjectBuildCoordinator(async (value) => { input = value; return await new Promise((resolve) => { finish = resolve; }); });
    coordinator.start(p.id, randomUUID()); await Promise.resolve(); db.exec("PRAGMA query_only=ON");
    try { assert.doesNotThrow(() => coordinator.closeAdmissions()); assert.equal(input.signal!.aborted, true); }
    finally { db.exec("PRAGMA query_only=OFF"); }
    finish(result({ cancelled: true })); await assert.rejects(coordinator.drain(), /readonly/);
    assert.equal(getProjectBuild(p.id)!.status, "cancelled");
  });

  test("close ne renverse pas une politique de sécurité qui interdit l'annulation", async () => {
    const p = project(); let input!: RunCommandInput; let finish!: (value: RunCommandResult) => void;
    const coordinator = new ProjectBuildCoordinator(async (value) => { input = value; return await new Promise((resolve) => { finish = resolve; }); });
    coordinator.start(p.id, randomUUID()); await Promise.resolve();
    coordinator.closeAdmissions(false); const closing = coordinator.close(); assert.equal(input.signal!.aborted, false);
    finish(result({ ok: false })); await closing; assert.equal(coordinator.activeCount, 0);
  });

  test("routes : schéma, appartenance projet, résultats persistants et suppression ciblée", async () => {
    const p = project(); const coordinator = new ProjectBuildCoordinator(async () => result({ staticArtifact: artifact() }));
    const app = Fastify(); registerProjectBuildRoutes(app, coordinator); await app.ready();
    try {
      assert.equal((await app.inject({ method: "POST", url: `/api/projects/${p.id}/builds`, payload: {} })).statusCode, 400);
      refused = true;
      assert.equal((await app.inject({ method: "POST", url: `/api/projects/${p.id}/builds`, payload: { requestKey: randomUUID() } })).statusCode, 403); refused = false;
      const response = await app.inject({ method: "POST", url: `/api/projects/${p.id}/builds`, payload: { requestKey: randomUUID() } });
      assert.equal(response.statusCode, 202); await coordinator.drain();
      const build = getProjectBuild(p.id)!; const base = `/api/projects/${p.id}/builds/${build.id}`;
      const preview = await app.inject(`${base}/preview/index.html`); assert.equal(preview.statusCode, 200);
      assert.match(preview.headers["content-security-policy"] as string, /script-src 'none'/);
      assert.match(preview.headers["content-type"] as string, /text\/html/); assert.match(preview.body, /Résultat/);
      const rootPreview = await app.inject(`${base}/preview/`);
      assert.equal(rootPreview.statusCode, 200); assert.equal(rootPreview.body, preview.body);
      assert.equal(rootPreview.headers["content-security-policy"], preview.headers["content-security-policy"]);
      assert.equal(rootPreview.headers["referrer-policy"], "no-referrer");
      for (const name of ["script.js", "inconnu.custom", "inconnu.constructor", "inconnu.__proto__"]) {
        const inert = await app.inject(`${base}/preview/${name}`);
        assert.equal(inert.statusCode, 200); assert.match(String(inert.headers["content-type"]), /^text\/plain/);
        assert.equal(inert.headers["x-content-type-options"], "nosniff"); assert.match(String(inert.headers["content-security-policy"]), /script-src 'none'/);
      }
      db.exec("PRAGMA query_only=ON");
      try {
        const failed = await app.inject({ method: "POST", url: `/api/projects/${p.id}/builds`, payload: { requestKey: randomUUID() } });
        assert.equal(failed.statusCode, 500); assert.notEqual(failed.json().ok, true);
      } finally { db.exec("PRAGMA query_only=OFF"); }
      assert.equal((await app.inject(`${base}/preview/missing`)).statusCode, 404);
      assert.equal((await app.inject(`/api/projects/absent/builds/${build.id}/preview/index.html`)).statusCode, 404);
      const download = await app.inject(`${base}/download`); assert.equal(download.statusCode, 200); assert.match(String(download.headers["content-disposition"]), /attachment/);
      assert.equal((await app.inject(`/api/projects/${p.id}/builds/latest`)).json().build.id, build.id);
      assert.equal((await app.inject(`/api/projects/${p.id}/builds/artifacts`)).json().artifacts.length, 1);
      for (const endpoint of ["latest", "artifacts"]) assert.equal((await app.inject(`/api/projects/absent/builds/${endpoint}`)).statusCode, 404);
      assert.equal((await app.inject({ method: "POST", url: `${base}/stop` })).json().build.status, "succeeded");
      assert.equal((await app.inject({ method: "DELETE", url: `${base}/artifact` })).statusCode, 200);
      assert.equal((await app.inject(`${base}/download`)).statusCode, 409);
      assert.equal((await app.inject(`${base}/preview/index.html`)).statusCode, 409);
      assert.equal((await app.inject(`/api/projects/${p.id}/builds/absent/download`)).statusCode, 404);
      assert.equal((await app.inject({ method: "POST", url: `/api/projects/${p.id}/builds/absent/stop` })).statusCode, 404);
      assert.equal((await app.inject({ method: "DELETE", url: `/api/projects/${p.id}/builds/absent/artifact` })).statusCode, 404);
    } finally { refused = false; await app.close(); await coordinator.close(); }
  });
}
