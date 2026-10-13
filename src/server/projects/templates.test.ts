// PR-B v0.96 — Tests des 7 templates : tool_ids valides + DAG cohérent.

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = mkdtempSync(join(tmpdir(), "boby-templates-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const { getTemplate, listTemplates } = await import("./templates.ts");

beforeEach(() => {
  reg._resetForTest();
  // Enregistre manuellement tous les tool_ids utilisés par les templates.
  const tools: Array<{ tool_id: string; server_id: string; description?: string }> = [
    { tool_id: "filesystem.create_directory", server_id: "filesystem" },
    { tool_id: "filesystem.write_file", server_id: "filesystem" },
    { tool_id: "filesystem.edit_file", server_id: "filesystem" },
    { tool_id: "git.commit", server_id: "git" },
    { tool_id: "gh.create_pr", server_id: "gh" },
    { tool_id: "npm.test", server_id: "npm" },
    { tool_id: "browser:navigate", server_id: "playwright" },
    { tool_id: "browser:get_text", server_id: "playwright" },
    { tool_id: "tavily.search", server_id: "tavily" },
    { tool_id: "slack.post_message", server_id: "slack" },
    { tool_id: "telegram.send_message", server_id: "telegram" },
    { tool_id: "media.fal.flux-2", server_id: "media" },
    { tool_id: "media.fal.veo-3-1", server_id: "media" },
    { tool_id: "gmail.send", server_id: "gmail" },
    { tool_id: "notion.create_page", server_id: "notion" },
    { tool_id: "boby_local.chat", server_id: "boby_local" },
  ];
  for (const t of tools) {
    reg.upsertEntry({
      tool_id: t.tool_id,
      server_id: t.server_id,
      description: t.description ?? t.tool_id,
      category: "dev",
      risk_level: "low",
    });
  }
});

function cleanup() {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
}

function validateDag(dag: Array<{ index: number; depends_on: number[] }>): void {
  const indices = new Set(dag.map((s) => s.index));
  assert.equal(indices.size, dag.length, "les index doivent être uniques");
  for (const s of dag) {
    for (const d of s.depends_on) {
      assert.ok(indices.has(d), `dépendance ${d} du step ${s.index} doit exister`);
      assert.ok(d < s.index, `dépendance ${d} du step ${s.index} doit être < index`);
    }
  }
}

describe("templates — 7 templates génèrent des DAG valides", () => {
  const templates = listTemplates();

  it("il y a exactement 7 templates", () => {
    assert.equal(templates.length, 7);
  });

  for (const tmpl of templates) {
    it(`${tmpl.id} : tool_ids existent en registry et DAG cohérent`, () => {
      const dag = tmpl.generate_workflow({ name: "Test", description: "Desc", niche: "tech", domain: "example.com" });
      assert.ok(dag.length > 0, "le DAG ne doit pas être vide");
      validateDag(dag);
      for (const s of dag) {
        const entry = reg.getEntry(s.tool_id);
        assert.ok(entry, `tool_id ${s.tool_id} doit exister dans tools_registry`);
      }
    });
  }
});

describe("templates — les dossiers parents existent avant les écritures", () => {
  it("cli-node crée src avant d'écrire les fichiers TypeScript", () => {
    const dag = getTemplate("cli-node")!.generate_workflow({
      name: "Audit CLI",
      command_purpose: "Afficher OK",
    });
    const mkdirSrc = dag.find((s) =>
      s.tool_id === "filesystem.create_directory" && String(s.args.path).endsWith("/src")
    );
    assert.ok(mkdirSrc, "le template doit créer le dossier src");
    for (const write of dag.filter((s) => String(s.args.path ?? "").includes("/src/"))) {
      assert.ok(write.depends_on.includes(mkdirSrc.index), `${String(write.args.path)} dépend de mkdir src`);
    }
  });

  it("web-blog crée posts avant d'écrire le premier article", () => {
    const dag = getTemplate("web-blog")!.generate_workflow({ name: "Audit Blog", niche: "IA" });
    const mkdirPosts = dag.find((s) =>
      s.tool_id === "filesystem.create_directory" && String(s.args.path).endsWith("/posts")
    );
    assert.ok(mkdirPosts, "le template doit créer le dossier posts");
    const article = dag.find((s) => String(s.args.path ?? "").endsWith("/posts/hello.mdx"));
    assert.ok(article?.depends_on.includes(mkdirPosts.index));
  });
});

// Cleanup final (node:test ne supporte pas afterAll natif en ESM simple, on garde process.on)
process.on("exit", cleanup);


it("web-vitrine produit un vrai build autonome et échappe les saisies HTML", () => {
  const dag = getTemplate("web-vitrine")!.generate_workflow({ name: '<script>"&</script>', description: "Texte <b> & 'fin'", domain: '<img src=x onerror=alert(1)>' });
  assert.ok(dag.every((step) => step.tool_id.startsWith("filesystem.")));
  assert.equal(getTemplate("web-vitrine")!.ask_for.some((field) => field.name === "name"), false);
  const directory = mkdtempSync(join(TMP, "build-"));
  for (const step of dag.filter((step) => step.tool_id === "filesystem.write_file")) {
    writeFileSync(join(directory, String(step.args.path).split("/").at(-1)!), String(step.args.content));
  }
  const html = readFileSync(join(directory, "index.html"), "utf8");
  assert.ok(html.includes("&lt;script&gt;&quot;&amp;&lt;/script&gt;"));
      assert.doesNotMatch(html, /<(?:script|img)(?:\s|>)/i);
  const result = spawnSync(process.execPath, ["build.mjs"], { cwd: directory, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Site construit/);
  assert.equal(readFileSync(join(directory, "dist/index.html"), "utf8"), html);
  assert.equal(readFileSync(join(directory, "dist/styles.css"), "utf8"), readFileSync(join(directory, "styles.css"), "utf8"));
});

it("le helper de recette conserve ses valeurs par défaut sans nom fourni", () => {
  const dag = getTemplate("web-vitrine")!.generate_workflow({ description: "Recette historique autonome" });
  assert.equal(dag[0].args.path, "site");
  const files = dag.filter((step) => step.tool_id === "filesystem.write_file");
  assert.deepEqual(files.map((step) => step.args.path), ["site/package.json", "site/index.html", "site/styles.css", "site/build.mjs"]);
  const directory = mkdtempSync(join(TMP, "defaults-"));
  for (const file of files) writeFileSync(join(directory, String(file.args.path).split("/").at(-1)!), String(file.args.content));
  assert.equal(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).name, "site");
  assert.match(readFileSync(join(directory, "index.html"), "utf8"), /<title>Mon site<\/title>/);
  const built = spawnSync(process.execPath, ["build.mjs"], { cwd: directory, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  for (const file of ["index.html", "styles.css"]) assert.deepEqual(readFileSync(join(directory, "dist", file)), readFileSync(join(directory, file)));
});
