// PR4 — tests DB + helpers memory_items + search + context.

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-memory-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { db, createProject, isMemoryFtsAvailable, _setMemoryFtsAvailableForTest } = await import("../db.ts");
const {
  createMemoryItem,
  listMemoryItems,
  getMemoryItem,
  archiveMemoryItem,
  activateMemoryItem,
  supersedeMemoryItem,
  searchMemoryItems,
  MemoryValidationError,
  MEMORY_KINDS,
} = await import("./items.ts");
const { buildContextPack } = await import("./context.ts");
const { withMemoryPrefix, getMemoryContextForProject } = await import("./inject.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  db.prepare("DELETE FROM memory_items").run();
  db.prepare("DELETE FROM projects").run();
});

function mkProject(slug: string): string {
  const p = createProject(slug, null, undefined, slug, null);
  return p.id;
}

describe("DB — create memory item", () => {
  it("crée avec defaults (sourceType=manual → status=active)", () => {
    const pid = mkProject("a");
    const it = createMemoryItem({
      projectId: pid, kind: "decision", title: "T", content: "C", sourceType: "manual",
    });
    assert.equal(it.status, "active");
    assert.equal(it.kind, "decision");
    assert.equal(it.project_id, pid);
    assert.equal(it.confidence, 1.0);
  });

  it("sourceType non-manual → status defaults to draft", () => {
    const pid = mkProject("b");
    const it = createMemoryItem({
      projectId: pid, kind: "gotcha", title: "T", content: "C", sourceType: "message", sourceId: "msg1",
    });
    assert.equal(it.status, "draft");
  });

  it("require project_id", () => {
    assert.throws(
      () => createMemoryItem({ projectId: "", kind: "fact", title: "T", content: "C", sourceType: "manual" }),
      (e: unknown) => e instanceof MemoryValidationError,
    );
  });

  it("require kind valide", () => {
    const pid = mkProject("k");
    for (const bad of ["banana", "", "DECISION", null]) {
      assert.throws(
        () => createMemoryItem({ projectId: pid, kind: bad as never, title: "T", content: "C", sourceType: "manual" }),
        (e: unknown) => e instanceof MemoryValidationError && e.field === "kind",
      );
    }
  });

  it("require title + content non vides", () => {
    const pid = mkProject("t");
    assert.throws(() => createMemoryItem({ projectId: pid, kind: "fact", title: "", content: "C", sourceType: "manual" }), (e: unknown) => e instanceof MemoryValidationError);
    assert.throws(() => createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "  ", sourceType: "manual" }), (e: unknown) => e instanceof MemoryValidationError);
  });

  it("reject invalid source_type", () => {
    const pid = mkProject("s");
    assert.throws(
      () => createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "C", sourceType: "spotify" as never }),
      (e: unknown) => e instanceof MemoryValidationError && e.field === "source_type",
    );
  });

  it("reject invalid status si fourni explicite", () => {
    const pid = mkProject("st");
    assert.throws(
      () => createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "C", sourceType: "manual", status: "draftish" as never }),
      (e: unknown) => e instanceof MemoryValidationError && e.field === "status",
    );
  });

  it("confidence borné [0,1]", () => {
    const pid = mkProject("c");
    assert.throws(() => createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "C", sourceType: "manual", confidence: -0.1 }), (e: unknown) => e instanceof MemoryValidationError);
    assert.throws(() => createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "C", sourceType: "manual", confidence: 1.1 }), (e: unknown) => e instanceof MemoryValidationError);
    const ok = createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "C", sourceType: "manual", confidence: 0.5 });
    assert.equal(ok.confidence, 0.5);
  });

  it("MEMORY_KINDS contient les 10 valeurs attendues", () => {
    for (const k of ["decision","fact","convention","command","gotcha","stack","preference","risk","todo","summary"]) {
      assert.ok((MEMORY_KINDS as readonly string[]).includes(k));
    }
  });
});

describe("DB — archive + supersede + activate", () => {
  it("archive marque status=archived (et est idempotent)", () => {
    const pid = mkProject("arch");
    const it = createMemoryItem({ projectId: pid, kind: "fact", title: "T", content: "C", sourceType: "manual" });
    assert.equal(archiveMemoryItem(it.id), true);
    const r = getMemoryItem(it.id);
    assert.equal(r?.status, "archived");
    assert.equal(archiveMemoryItem(it.id), false, "idempotent");
  });

  it("activate fait draft → active", () => {
    const pid = mkProject("act");
    const it = createMemoryItem({ projectId: pid, kind: "gotcha", title: "T", content: "C", sourceType: "message", sourceId: "m1" });
    assert.equal(it.status, "draft");
    assert.equal(activateMemoryItem(it.id), true);
    assert.equal(getMemoryItem(it.id)?.status, "active");
    assert.equal(activateMemoryItem(it.id), false, "déjà active");
  });

  it("supersede : old → superseded, new → active avec supersedes_id ref", () => {
    const pid = mkProject("sup");
    const old = createMemoryItem({ projectId: pid, kind: "decision", title: "Old", content: "old text", sourceType: "manual" });
    const r = supersedeMemoryItem({
      oldId: old.id,
      newInput: { projectId: "ignored-forced-to-pid", kind: "decision", title: "New", content: "new text", sourceType: "manual" },
    });
    assert.ok(r);
    assert.equal(r!.old.status, "superseded");
    assert.equal(r!.new_.status, "active");
    assert.equal(r!.new_.project_id, pid, "new item DOIT être sur le même projet (anti cross-project)");
    assert.equal(r!.new_.supersedes_id, old.id);
  });

  it("supersede d'un item déjà superseded → null", () => {
    const pid = mkProject("sup2");
    const old = createMemoryItem({ projectId: pid, kind: "fact", title: "Old", content: "x", sourceType: "manual" });
    supersedeMemoryItem({
      oldId: old.id,
      newInput: { projectId: pid, kind: "fact", title: "v2", content: "x2", sourceType: "manual" },
    });
    const r = supersedeMemoryItem({
      oldId: old.id,
      newInput: { projectId: pid, kind: "fact", title: "v3", content: "x3", sourceType: "manual" },
    });
    assert.equal(r, null);
  });
});

describe("DB — list + project isolation", () => {
  it("list par défaut renvoie active uniquement", () => {
    const pid = mkProject("li");
    createMemoryItem({ projectId: pid, kind: "fact", title: "A", content: "a", sourceType: "manual" });
    const d = createMemoryItem({ projectId: pid, kind: "fact", title: "D", content: "d", sourceType: "message", sourceId: "x" });
    assert.equal(d.status, "draft");
    const items = listMemoryItems({ projectId: pid });
    assert.equal(items.length, 1, "draft exclu par défaut");
  });

  it("list avec status:'all' renvoie tout", () => {
    const pid = mkProject("li2");
    createMemoryItem({ projectId: pid, kind: "fact", title: "A", content: "a", sourceType: "manual" });
    createMemoryItem({ projectId: pid, kind: "fact", title: "D", content: "d", sourceType: "message", sourceId: "x" });
    const items = listMemoryItems({ projectId: pid, status: "all" });
    assert.equal(items.length, 2);
  });

  it("list filtre par kind", () => {
    const pid = mkProject("li3");
    createMemoryItem({ projectId: pid, kind: "decision", title: "D", content: "x", sourceType: "manual" });
    createMemoryItem({ projectId: pid, kind: "convention", title: "C", content: "x", sourceType: "manual" });
    const items = listMemoryItems({ projectId: pid, kind: "decision" });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, "decision");
  });

  it("list filtre par source_type", () => {
    const pid = mkProject("li-source");
    createMemoryItem({ projectId: pid, kind: "fact", title: "Manual", content: "x", sourceType: "manual" });
    createMemoryItem({
      projectId: pid, kind: "fact", title: "Message", content: "y",
      sourceType: "message", sourceId: "msg-source", status: "active",
    });
    const items = listMemoryItems({ projectId: pid, status: "all", sourceType: "message" });
    assert.equal(items.length, 1);
    assert.equal(items[0].source_type, "message");
  });

  it("project isolation : items de A invisibles depuis B", () => {
    const a = mkProject("a-iso");
    const b = mkProject("b-iso");
    createMemoryItem({ projectId: a, kind: "fact", title: "secret-a", content: "x", sourceType: "manual" });
    createMemoryItem({ projectId: b, kind: "fact", title: "secret-b", content: "y", sourceType: "manual" });
    const listA = listMemoryItems({ projectId: a });
    const listB = listMemoryItems({ projectId: b });
    assert.equal(listA.length, 1);
    assert.equal(listA[0].title, "secret-a");
    assert.equal(listB.length, 1);
    assert.equal(listB[0].title, "secret-b");
  });
});

describe("Search — exact + filter status + project isolation", () => {
  it("FTS5 (ou LIKE fallback) trouve par mot du title", () => {
    const pid = mkProject("se");
    createMemoryItem({ projectId: pid, kind: "fact", title: "Auth token Keychain", content: "Stocké via security CLI", sourceType: "manual" });
    createMemoryItem({ projectId: pid, kind: "fact", title: "Database SQLite", content: "Fichier local", sourceType: "manual" });
    const r = searchMemoryItems({ projectId: pid, query: "Keychain" });
    assert.equal(r.length, 1);
    assert.ok(r[0].title.includes("Keychain"));
  });

  it("search exclut archived/superseded par défaut", () => {
    const pid = mkProject("se2");
    const a = createMemoryItem({ projectId: pid, kind: "fact", title: "Visible", content: "x", sourceType: "manual" });
    const b = createMemoryItem({ projectId: pid, kind: "fact", title: "Hidden", content: "x", sourceType: "manual" });
    archiveMemoryItem(b.id);
    const r = searchMemoryItems({ projectId: pid, query: "Visible" });
    assert.equal(r.length, 1);
    const r2 = searchMemoryItems({ projectId: pid, query: "Hidden" });
    assert.equal(r2.length, 0);
    void a;
  });

  it("search status='all' renvoie aussi archived", () => {
    const pid = mkProject("se3");
    const b = createMemoryItem({ projectId: pid, kind: "fact", title: "Hidden", content: "x", sourceType: "manual" });
    archiveMemoryItem(b.id);
    const r = searchMemoryItems({ projectId: pid, query: "Hidden", status: "all" });
    assert.equal(r.length, 1);
  });

  it("search combine filtres status, kind et source_type", () => {
    const pid = mkProject("se-filters");
    createMemoryItem({ projectId: pid, kind: "decision", title: "FILTERNONCE manual", content: "x", sourceType: "manual" });
    createMemoryItem({
      projectId: pid, kind: "decision", title: "FILTERNONCE message", content: "y",
      sourceType: "message", sourceId: "msg-filter", status: "active",
    });
    createMemoryItem({
      projectId: pid, kind: "fact", title: "FILTERNONCE other kind", content: "z",
      sourceType: "message", sourceId: "msg-other", status: "active",
    });
    const r = searchMemoryItems({
      projectId: pid,
      query: "FILTERNONCE",
      status: "active",
      kind: "decision",
      sourceType: "message",
    });
    assert.equal(r.length, 1);
    assert.equal(r[0].title, "FILTERNONCE message");
  });

  it("search project isolation (A ne voit pas B)", () => {
    const a = mkProject("sa");
    const b = mkProject("sb");
    createMemoryItem({ projectId: a, kind: "fact", title: "shared-word foo", content: "x", sourceType: "manual" });
    createMemoryItem({ projectId: b, kind: "fact", title: "shared-word bar", content: "y", sourceType: "manual" });
    const ra = searchMemoryItems({ projectId: a, query: "shared-word" });
    assert.equal(ra.length, 1);
    assert.ok(ra[0].title.includes("foo"));
  });

  it("FTS5 disponible (cf isMemoryFtsAvailable)", () => {
    assert.equal(isMemoryFtsAvailable(), true, "build de test doit avoir FTS5");
  });

  it("fallback LIKE échappe %/_ et combine status, kind et source", () => {
    const pid = mkProject("se-like-fallback");
    createMemoryItem({
      projectId: pid,
      kind: "decision",
      title: "Budget 100%_safe",
      content: "cible",
      sourceType: "message",
      sourceId: "msg-like",
      status: "active",
    });
    createMemoryItem({
      projectId: pid,
      kind: "fact",
      title: "Budget 100XXsafe",
      content: "ne doit pas matcher",
      sourceType: "manual",
    });
    _setMemoryFtsAvailableForTest(false);
    try {
      const matches = searchMemoryItems({
        projectId: pid,
        query: "100%_safe",
        status: "active",
        kind: "decision",
        sourceType: "message",
      });
      assert.deepEqual(matches.map((item) => item.title), ["Budget 100%_safe"]);
    } finally {
      _setMemoryFtsAvailableForTest(true);
    }
  });
});

describe("Context pack", () => {
  it("renvoie seulement les items active", () => {
    const pid = mkProject("cx");
    createMemoryItem({ projectId: pid, kind: "decision", title: "D-active", content: "x", sourceType: "manual" });
    const draft = createMemoryItem({ projectId: pid, kind: "fact", title: "Draft", content: "y", sourceType: "message", sourceId: "m" });
    assert.equal(draft.status, "draft");
    const pack = buildContextPack({ projectId: pid });
    assert.equal(pack.items.length, 1);
    assert.equal(pack.items[0].title, "D-active");
  });

  it("respecte cap maxItems", () => {
    const pid = mkProject("cx2");
    for (let i = 0; i < 15; i++) {
      createMemoryItem({ projectId: pid, kind: "fact", title: `F${i}`, content: `c${i}`, sourceType: "manual" });
    }
    const pack = buildContextPack({ projectId: pid, maxItems: 5 });
    assert.equal(pack.items.length, 5);
    assert.equal(pack.truncated, true);
  });

  it("respecte cap maxChars", () => {
    const pid = mkProject("cx3");
    const longContent = "x".repeat(500);
    for (let i = 0; i < 10; i++) {
      createMemoryItem({ projectId: pid, kind: "fact", title: `T${i}`, content: longContent, sourceType: "manual" });
    }
    const pack = buildContextPack({ projectId: pid, maxItems: 100, maxChars: 1000 });
    assert.ok(pack.text.length <= 1100, `taille ${pack.text.length}`);
    assert.equal(pack.truncated, true);
  });

  it("inclut citations [memory:<id> kind:<k> source:<src>]", () => {
    const pid = mkProject("cx4");
    const it = createMemoryItem({ projectId: pid, kind: "decision", title: "Cite-me", content: "z", sourceType: "manual" });
    const pack = buildContextPack({ projectId: pid });
    assert.ok(pack.text.includes(`[memory:${it.id.slice(0, 8)}`), "citation memory id");
    assert.ok(pack.text.includes("kind:decision"));
    assert.ok(pack.text.includes("source:manual"));
  });

  it("project A ne fuit pas dans project B", () => {
    const a = mkProject("cxa");
    const b = mkProject("cxb");
    createMemoryItem({ projectId: a, kind: "fact", title: "secret-a", content: "x", sourceType: "manual" });
    createMemoryItem({ projectId: b, kind: "fact", title: "secret-b", content: "y", sourceType: "manual" });
    const packA = buildContextPack({ projectId: a });
    const packB = buildContextPack({ projectId: b });
    assert.ok(packA.text.includes("secret-a"));
    assert.ok(!packA.text.includes("secret-b"));
    assert.ok(packB.text.includes("secret-b"));
    assert.ok(!packB.text.includes("secret-a"));
  });

  it("vide si aucun item active → text=''", () => {
    const pid = mkProject("cxe");
    const pack = buildContextPack({ projectId: pid });
    assert.equal(pack.text, "");
    assert.equal(pack.items.length, 0);
  });

  it("ordering : decisions en haut, summary en bas", () => {
    const pid = mkProject("cxord");
    const dec = createMemoryItem({ projectId: pid, kind: "decision", title: "DEC", content: "x", sourceType: "manual" });
    const sum = createMemoryItem({ projectId: pid, kind: "summary", title: "SUM", content: "y", sourceType: "manual" });
    const pack = buildContextPack({ projectId: pid });
    assert.equal(pack.items[0].id, dec.id);
    assert.equal(pack.items[1].id, sum.id);
  });
});

describe("Prompt injection — withMemoryPrefix", () => {
  it("project conversation : prefix le system avec memory context", () => {
    const pid = mkProject("inj");
    createMemoryItem({ projectId: pid, kind: "decision", title: "K", content: "v", sourceType: "manual" });
    const sys = "Tu es un agent.";
    const wrapped = withMemoryPrefix(sys, pid, { touch: false });
    assert.ok(wrapped.includes("Project Memory"));
    assert.ok(wrapped.includes("Tu es un agent."));
    assert.ok(wrapped.includes("[memory:"));
  });

  it("non-project conversation : pas d'injection", () => {
    const wrapped = withMemoryPrefix("sys orig", null);
    assert.equal(wrapped, "sys orig");
    const wrapped2 = withMemoryPrefix("sys orig", undefined);
    assert.equal(wrapped2, "sys orig");
  });

  it("project sans item active : pas d'injection (text vide → systemPrompt inchangé)", () => {
    const pid = mkProject("injempty");
    const sys = "Tu es un agent.";
    const wrapped = withMemoryPrefix(sys, pid);
    assert.equal(wrapped, sys, "pas d'items active → pas de prefix");
  });

  it("getMemoryContextForProject expose itemIds (citations)", () => {
    const pid = mkProject("ctxids");
    const a = createMemoryItem({ projectId: pid, kind: "fact", title: "F", content: "c", sourceType: "manual" });
    const pack = getMemoryContextForProject(pid);
    assert.ok(pack.items.some((i) => i.id === a.id));
  });
});
