import {test, mock, after} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const root=mkdtempSync(join(tmpdir(),"boby-no-fts-"));
process.env.BOBY_DB_PATH=join(root,"test.sqlite");
const {db,createProject,createConversation}=await import("../db.ts");
const original=db.exec.bind(db);
const block=mock.method(db,"exec",(sql:string)=>{
 if(sql.includes("CREATE VIRTUAL TABLE IF NOT EXISTS memory_v2_chunks_fts"))throw new Error("fixture FTS unavailable at boot");
 return original(sql);
});
const {insertChunk,isV2FtsAvailable}=await import("./schema.ts");block.mock.restore();
const {searchV2}=await import("./retrieval.ts");
after(()=>rmSync(root,{recursive:true,force:true}));
test("sans FTS au démarrage, la recherche conserve les frontières projet et globales",()=>{
 assert.equal(isV2FtsAvailable(),false);
 const a=createProject("A",null),b=createProject("B",null);
 for(const [id,project] of [["allowed",a],["foreign",b]] as const){
  const conversation=createConversation(id,"direct",project.id);
  insertChunk({id,source:"conversation",source_path:id,chunk_idx:0,title:"needle",content:"needle",project_id:project.id,conversation_id:conversation.id});
 }
 insertChunk({id:"global",source:"doc",source_path:"global.md",chunk_idx:0,title:"needle",content:"needle"});
 assert.deepEqual(searchV2("needle",{scope:{projectId:a.id}}).map(x=>x.id),["allowed"]);
 assert.deepEqual(searchV2("needle",{scope:{projectId:a.id,includeGlobal:true}}).map(x=>x.id).sort(),["allowed","global"]);
 assert.deepEqual(searchV2("needle",{source:"doc",scope:{projectId:a.id}}),[]);
 assert.deepEqual(searchV2("needle",{source:"doc",scope:{projectId:a.id,includeGlobal:true}}).map(x=>x.id),["global"]);
 assert.deepEqual(searchV2("needle",{scope:{}}),[]);
});

test("sans FTS, les accents et leurs variantes trouvent le même extrait existant", () => {
  const project = createProject("Notes francophones", null);
  const c = createConversation("Notes", "direct", project.id);
  insertChunk({ id: "accent", source: "conversation", source_path: "notes", chunk_idx: 0,
    title: "Soutenance", content: "Préparer une mémoire.", project_id: project.id, conversation_id: c.id });
  for (const term of ["mémoire", "memoire", "ME\u0301MOIRE", "soutenance"]) {
    assert.deepEqual(searchV2(term, { scope: { projectId: project.id } }).map((r) => r.id), ["accent"], term);
  }
  assert.deepEqual(searchV2("introuvable", { scope: { projectId: project.id } }), []);
});
