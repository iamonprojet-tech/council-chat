import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "boby-project-archive-routes-"));
process.env.BOBY_DB_PATH = join(tmp, "test.sqlite");
process.env.NODE_ENV = "test";

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../app.ts");
const { createAuthSession, createProject } = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  ({ app } = await buildApp({ port: 0, labIsolated: true }));
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

test("API Projet expose active|archived et restaure la même ligne", async () => {
  const project = createProject("Projet route restaurable", null);

  const archived = await app.inject({
    method: "POST",
    url: `/api/projects/${project.id}/archive`,
    headers: { cookie },
    payload: { archived: true },
  });
  assert.equal(archived.statusCode, 200, archived.body);

  const activeList = await app.inject({ method: "GET", url: "/api/projects?scope=active", headers: { cookie } });
  const archivedList = await app.inject({ method: "GET", url: "/api/projects?scope=archived", headers: { cookie } });
  assert.equal(activeList.statusCode, 200, activeList.body);
  assert.equal(archivedList.statusCode, 200, archivedList.body);
  assert.ok(!(activeList.json() as { projects: Array<{ id: string }> }).projects.some((p) => p.id === project.id));
  assert.ok((archivedList.json() as { projects: Array<{ id: string }> }).projects.some((p) => p.id === project.id));

  const restored = await app.inject({
    method: "POST",
    url: `/api/projects/${project.id}/archive`,
    headers: { cookie },
    payload: { archived: false },
  });
  assert.equal(restored.statusCode, 200, restored.body);
  const activeAgain = await app.inject({ method: "GET", url: "/api/projects?scope=active", headers: { cookie } });
  assert.ok((activeAgain.json() as { projects: Array<{ id: string }> }).projects.some((p) => p.id === project.id));
});

test("API Projet refuse un scope ou un état d'archive ambigus", async () => {
  const project = createProject("Projet route validation", null);
  const scope = await app.inject({ method: "GET", url: "/api/projects?scope=deleted", headers: { cookie } });
  assert.equal(scope.statusCode, 400);

  const archived = await app.inject({
    method: "POST",
    url: `/api/projects/${project.id}/archive`,
    headers: { cookie },
    payload: { archived: "oui" },
  });
  assert.equal(archived.statusCode, 400);

  const missingState = await app.inject({
    method: "POST",
    url: `/api/projects/${project.id}/archive`,
    headers: { cookie },
    payload: {},
  });
  assert.equal(missingState.statusCode, 400);

  const defaultProjectList = await app.inject({
    method: "GET",
    url: "/api/projects",
    headers: { cookie },
  });
  assert.equal(defaultProjectList.statusCode, 200);

  const defaultConversationList = await app.inject({
    method: "GET",
    url: "/api/conversations",
    headers: { cookie },
  });
  assert.equal(defaultConversationList.statusCode, 200);

  const primitiveBody = await app.inject({
    method: "POST",
    url: `/api/conversations/${project.id}/archive`,
    headers: { cookie, "content-type": "application/json" },
    payload: JSON.stringify("oui"),
  });
  assert.equal(primitiveBody.statusCode, 400);
});
