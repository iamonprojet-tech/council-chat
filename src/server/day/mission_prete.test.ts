// « Confier un projet » : un projet prêt figure dans « À valider » (que l'application Mac notifie), et en sort une fois accepté.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-day-mission-")), "t.sqlite");
await import("../app.ts"); // toutes les tables lues par « Ma journée »
const { createConversation } = await import("../db.ts");
const { insertMission, saveMission } = await import("../mission/store.ts");
const { buildDay } = await import("./routes.ts");

test("un projet prêt attend la validation, un projet accepté n'attend plus", () => {
  const conv = createConversation("t", "boby");
  const at = new Date().toISOString();
  const m = {
    id: "m1", conversationId: conv.id, request: "un site", title: "Site du salon", state: "building" as const, step: 2 as const, live: "", plan: null,
    builder: { id: "claude", name: "Claude" }, reviewer: null, turns: { used: 1, max: 4 }, calls: 2, estimate: "", findings: [], hasPreview: true,
    summary: null, question: null, error: null, startedAt: at, updatedAt: at, finishedAt: null,
  };
  insertMission(m);
  const ids = () => buildDay({ userId: "bibi", now: new Date() }).to_validate.items.map((i) => i.id);
  assert.ok(!ids().includes("mission:m1"), "en cours : rien à valider");
  saveMission({ ...m, state: "ready" });
  const item = buildDay({ userId: "bibi", now: new Date() }).to_validate.items.find((i) => i.id === "mission:m1");
  assert.equal(item?.title, "Projet prêt : Site du salon");
  assert.deepEqual(item?.target, { nav: "chats", conversation_id: conv.id });
  assert.equal(buildDay({ userId: "bibi", conversationId: conv.id, now: new Date() }).to_validate.items.some((i) => i.id === "mission:m1"), true);
  saveMission({ ...m, state: "done" });
  assert.ok(!ids().includes("mission:m1"), "accepté : plus rien à valider");
});
