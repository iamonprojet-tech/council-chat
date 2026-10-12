import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("deux processus : migration des anciennes identités et mémoires sans perte ni injection implicite", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-unified-migration-"));
  const env = { ...process.env, NODE_ENV: "test", BOBY_DB_PATH: join(root, "legacy.sqlite"), BOBY_DATA_ROOT: root, BOBY_LOG_DIR: join(root, "logs"), BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"), BOBY_KEYCHAIN_FILE: join(root, "keychain.json") };
  const run = (source: string) => {
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", source], { env, encoding: "utf8", timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const original = run(`
      const {db}=await import('./src/server/db.ts');
      const store=await import('./src/server/agentic/store.ts');
      const {insertChunk}=await import('./src/server/memory_v2/schema.ts');
      const row=store.createRun({user_id:'fixture',conversation_id:'legacy-conversation',goal:'historical goal',model:'historical-model'});
      store.updateRun(row.id,{status:'needs_confirm',confirm_id:'historical-confirm'});
      insertChunk({id:'legacy-chunk',source:'conversation',source_path:'legacy',chunk_idx:0,title:'historical',content:'PRIVATE_LEGACY_MEMORY'});
      db.exec('ALTER TABLE agentic_runs DROP COLUMN driver_identity_json');
      db.exec('DROP INDEX idx_v2_chunks_scope');
      db.exec('ALTER TABLE memory_v2_chunks DROP COLUMN project_id');
      db.exec('ALTER TABLE memory_v2_chunks DROP COLUMN conversation_id');
      console.log(JSON.stringify({id:row.id})); db.close();
    `);
    const restored = run(`
      const {db}=await import('./src/server/db.ts');
      const {getRun}=await import('./src/server/agentic/store.ts');
      const {buildV2Context}=await import('./src/server/memory_v2/inject.ts');
      const row=getRun(${JSON.stringify(original.id)});
      const chunk=db.prepare('SELECT * FROM memory_v2_chunks WHERE id=?').get('legacy-chunk');
      const context=buildV2Context({query:'PRIVATE_LEGACY_MEMORY'});
      console.log(JSON.stringify({row,chunk,context})); db.close();
    `);
    assert.equal(restored.row.goal, "historical goal");
    assert.equal(restored.row.model, "historical-model");
    assert.equal(restored.row.status, "needs_confirm");
    assert.equal(restored.row.confirm_id, "historical-confirm");
    assert.equal(restored.row.driver_identity, null);
    assert.equal(restored.chunk.content, "PRIVATE_LEGACY_MEMORY");
    assert.equal(restored.chunk.project_id, null);
    assert.equal(restored.chunk.conversation_id, null);
    assert.equal(restored.context.text, "");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
