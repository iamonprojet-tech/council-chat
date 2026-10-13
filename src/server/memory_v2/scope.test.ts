import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.BOBY_DB_PATH=join(mkdtempSync(join(tmpdir(),'boby-scope-')),'db.sqlite');
const {db,createProject,createConversation}=await import('../db.ts');
const {insertChunk,purgeAllChunks}=await import('./schema.ts');
const {searchV2}=await import('./retrieval.ts');
const {buildV2Context,withMemoryV2Prefix}=await import('./inject.ts');
const a=createProject('A',null),b=createProject('B',null);
const ca=createConversation('A','direct',a.id),cb=createConversation('B','direct',b.id),personal=createConversation('Personal','direct');
function chunk(id:string,scope:Record<string,string>={}){insertChunk({id,source:'conversation',source_path:id,chunk_idx:0,title:'needle',content:'needle '+id,priority_boost:1,...scope});}
chunk('allowed',{project_id:a.id,conversation_id:ca.id});
for(let i=0;i<90;i++)chunk('foreign-'+i,{project_id:b.id,conversation_id:cb.id});
chunk('legacy-unknown');chunk('personal',{conversation_id:personal.id});
insertChunk({id:'global',source:'doc',source_path:'global.md',chunk_idx:0,title:'needle',content:'needle global'});
test('scope filtered before top-k; explicit global opt-in never includes foreign conversations',()=>{
 for(const query of ['needle','','the']){
  assert.deepEqual(searchV2(query,{k:1,scope:{projectId:a.id}}).map(x=>x.id),['allowed']);
  const ids=searchV2(query,{scope:{projectId:a.id,includeGlobal:true}}).map(x=>x.id).sort();assert.deepEqual(ids,['allowed','global']);
 }
 assert.deepEqual(searchV2('needle',{scope:{conversationId:personal.id}}).map(x=>x.id),['personal']);
 assert.equal(buildV2Context({query:'needle'}).text,'');
 assert.deepEqual(searchV2('needle',{scope:{projectId:"' OR 1=1 --"}}),[]);
});
test('moving and deleting conversation invalidates stale project memory without reindex',()=>{
 db.prepare('UPDATE conversations SET project_id=? WHERE id=?').run(b.id,ca.id);
 assert.deepEqual(searchV2('needle',{scope:{projectId:a.id}}),[]);
 assert.deepEqual(searchV2('needle',{scope:{conversationId:ca.id}}).map(x=>x.id),['allowed']);
 db.prepare('DELETE FROM conversations WHERE id=?').run(ca.id);
 assert.deepEqual(searchV2('needle',{scope:{conversationId:ca.id}}),[]);
});
test('FTS failure keeps scope in LIKE fallback; keywordless fallback also constrained',()=>{
 db.exec('DROP TABLE memory_v2_chunks_fts');
 for(const query of ['needle','the','']) assert.deepEqual(searchV2(query,{scope:{conversationId:personal.id}}).map(x=>x.id),['personal']);
 assert.equal(searchV2('needle',{scope:{}}).length,0);
});

test('absence de portée et filtres de source restent fermés dans les replis',()=>{
 assert.equal(withMemoryV2Prefix('SYSTEM_ONLY','needle'),'SYSTEM_ONLY');
 for(const query of ['needle','the','']) {
  assert.deepEqual(searchV2(query,{source:'conversation',scope:{conversationId:personal.id}}).map(x=>x.id),['personal']);
  assert.deepEqual(searchV2(query,{source:'doc',scope:{conversationId:personal.id}}),[]);
 }
});
