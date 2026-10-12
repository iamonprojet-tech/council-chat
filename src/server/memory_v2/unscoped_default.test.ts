import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root=mkdtempSync(join(tmpdir(),"boby-memory-default-"));
Object.assign(process.env,{BOBY_DATA_ROOT:root,BOBY_DB_PATH:join(root,"db.sqlite"),BOBY_KEYCHAIN_FILE:join(root,"keys.json"),BOBY_LOG_DIR:join(root,"logs"),BOBY_AUDIT_JSONL_PATH:join(root,"audit.jsonl")});
const {db,createProject,createConversation}=await import("../db.ts");
const {insertChunk}=await import("./schema.ts");
const {searchV2}=await import("./retrieval.ts");
const a=createProject("A",null),b=createProject("B",null);
for(const p of [a,b]){const c=createConversation(p.name,"direct",p.id);insertChunk({id:p.id,source:"conversation",source_path:p.id,chunk_idx:0,title:"needle",content:"needle "+p.id,project_id:p.id,conversation_id:c.id});}
after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
test("missing scope is closed; only explicit owner inspection may span projects, including fallbacks",()=>{
 for(const mode of ["fts","fallback"]){
  if(mode==="fallback")db.exec("DROP TABLE memory_v2_chunks_fts");
  for(const q of ["needle","the",""]){
   assert.deepEqual(searchV2(q),[],mode+": omitted options");
   assert.deepEqual(searchV2(q,{k:1}),[],mode+": omitted scope");
   assert.deepEqual(searchV2(q,{source:"conversation"}),[]);
   assert.equal(searchV2(q,{unscoped:true}).length,2);
   assert.deepEqual(searchV2(q,{unscoped:true,scope:{projectId:a.id}}).map(x=>x.id),[a.id]);
  }
 }
});
