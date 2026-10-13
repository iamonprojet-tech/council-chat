import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import Fastify from 'fastify';
const root=mkdtempSync(join(tmpdir(),'boby-project-editor-'));
process.env.BOBY_PROJECTS_ROOT=join(root,'projects'); process.env.BOBY_DB_PATH=join(root,'db.sqlite');
const {createProject,createConversation,db,decidePatchProposal}=await import('../db.ts');
const {registerProjectEditorRoutes,draftDiff}=await import('./project_routes.ts');
const repo=join(process.env.BOBY_PROJECTS_ROOT,'fixture','repo');mkdirSync(repo,{recursive:true});
const git=(...args:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args],{cwd:repo,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).toString().trim();
git('init','-q');writeFileSync(join(repo,'one.ts'),'export const one = 1;\n');writeFileSync(join(repo,'two.ts'),'export const two = 2;\n');git('add','one.ts','two.ts');git('-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','fixture');
const project=createProject('Fixture',repo,undefined,'fixture',repo);const other=createProject('Other',null);
const conv=createConversation('Bound','direct',project.id);const foreign=createConversation('Foreign','direct',other.id);
const app=Fastify();registerProjectEditorRoutes(app);after(()=>app.close());
const base='/api/projects/'+project.id+'/editor';
const get=(url:string)=>app.inject({method:'GET',url});
const post=(url:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url,payload});
let first:Record<string,unknown>, patchId='';
test('real project read, two drafts, conflict protection, proposal and persisted rejection',async()=>{
 const tree=await get(base+'/tree');assert.equal(tree.statusCode,200);assert.equal(tree.json().project_id,project.id);
 const a=(await get(base+'/file?path=one.ts')).json();first=a;
 assert.equal(a.content,'export const one = 1;\n');
 const save=await post(base+'/file',{...a,content:'export const one = 10;\n'});assert.equal(save.statusCode,200,save.body);
 assert.equal((await post(base+'/file',{...a,content:'overwrite stale tab'})).statusCode,409);
 const b=(await get(base+'/file?path=two.ts')).json();assert.equal((await post(base+'/file',{...b,content:'export const two = 20;\n'})).statusCode,200);
 assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),a.content);
 assert.equal((await get(base+'/file?path=one.ts')).json().content,'export const one = 10;\n');
 assert.equal((await post(base+'/proposals',{title:'Two files',conversation_id:foreign.id})).statusCode,409);
 const response=await post(base+'/proposals',{title:'Two files',conversation_id:conv.id});assert.equal(response.statusCode,201,response.body);
 const p=response.json().patch;patchId=p.id;assert.equal(p.project_id,project.id);assert.equal(p.status,'pending');assert.equal(p.verification,'unverified');assert.equal(p.base_ref,git('rev-parse','HEAD'));
 assert.match(p.diff_text,/one.ts/);assert.match(p.diff_text,/two.ts/);
 // Independent Git parser validates the produced diff; no apply and no provider.
 execFileSync('/usr/bin/git',['apply','--check','-'],{cwd:repo,input:p.diff_text});
 assert.equal(decidePatchProposal(p.id,'rejected','local fixture'),true);
 const history=(await get(base+'/proposals')).json().proposals;
 assert.equal(history[0].status,'rejected');assert.equal(history[0].conversation_id,conv.id);
 assert.equal(readFileSync(join(repo,'two.ts'),'utf8'),b.content);
 assert.equal((await post(base+'/proposals',{title:'retry'})).statusCode,409);
});
test('traversal, sensitive files, directory, symlink and other project refused',async()=>{
 writeFileSync(join(repo,'.env'),'fixture');symlinkSync('/etc/hosts',join(repo,'leak.txt'));
 for(const path of ['../outside.ts','.env','.git/config','leak.txt','one.ts/sub.ts','/etc/hosts']){
  assert.equal((await get(base+'/file?path='+encodeURIComponent(path))).statusCode,400,path);
 }
 assert.equal((await get('/api/projects/'+other.id+'/editor/tree')).statusCode,409);
 assert.equal((await get('/api/projects/absent/editor/tree')).statusCode,404);
 const invalid=await post(base+'/file',{path:'one.ts',content:10});assert.equal(invalid.statusCode,400);
});
test('disk drift after read refuses edit and preserves saved proposal',async()=>{
 const before=(await get(base+'/file?path=one.ts')).json();writeFileSync(join(repo,'one.ts'),'local human edit\n');
 assert.equal((await post(base+'/file',{...before,content:'overwrite'})).statusCode,409);
 assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'local human edit\n');
 assert.equal((db.prepare('SELECT status FROM patch_proposals WHERE id=?').get(patchId) as {status:string}).status,'rejected');
});
test('stale tab cannot overwrite a recreated draft after proposal creation',async()=>{
 const opened=(await get(base+'/file?path=two.ts')).json();
 const saved=await post(base+'/file',{...opened,content:'export const two = 21;\n'});assert.equal(saved.statusCode,200,saved.body);
 const stale=(await get(base+'/file?path=two.ts')).json();
 assert.equal((await post(base+'/proposals',{conversation_id:conv.id})).statusCode,201);
 const fresh=(await get(base+'/file?path=two.ts')).json();
 const recreated=await post(base+'/file',{...fresh,content:'export const two = 22;\n'});assert.equal(recreated.statusCode,200,recreated.body);
 const overwrite=await post(base+'/file',{...stale,content:'export const two = 99;\n'});
 assert.equal(overwrite.statusCode,409,'old tab must not acquire the new draft generation');
 assert.equal((await get(base+'/file?path=two.ts')).json().content,'export const two = 22;\n');
 assert.ok(recreated.json().draft_version>stale.draft_version);
});
test('draft generation survives deletion and a new server process',async()=>{
 const stale=(await get(base+'/file?path=two.ts')).json();
 assert.equal((await post(base+'/proposals',{conversation_id:conv.id})).statusCode,201);
 const child=execFileSync(process.execPath,['--input-type=module','--eval',`
  import Fastify from 'fastify';
  const {registerProjectEditorRoutes,draftDiff}=await import(${JSON.stringify(new URL('./project_routes.ts',import.meta.url).href)});
  const app=Fastify();registerProjectEditorRoutes(app);
  const opened=(await app.inject({method:'GET',url:${JSON.stringify(base+'/file?path=two.ts')}})).json();
  const saved=await app.inject({method:'POST',url:${JSON.stringify(base+'/file')},payload:{...opened,content:'export const two = 24;\\n'}});
  process.stdout.write(JSON.stringify({status:saved.statusCode,result:saved.json()}));
  await app.close();process.exit(0);
 `],{encoding:'utf8',timeout:10000});
 const created=JSON.parse(child);assert.equal(created.status,200);assert.ok(created.result.draft_version>stale.draft_version);
 assert.equal((await post(base+'/file',{...stale,content:'stale after restart'})).statusCode,409);
 assert.equal((await get(base+'/file?path=two.ts')).json().content,'export const two = 24;\n');
});
test('existing drafts seed the persistent version counter during migration',async()=>{
 db.prepare('UPDATE project_editor_drafts SET version=100 WHERE project_id=? AND path=?').run(project.id,'two.ts');
 db.prepare('DELETE FROM project_editor_versions WHERE project_id=?').run(project.id);
 const migrated=Fastify();registerProjectEditorRoutes(migrated);
 try {
  const old=(await get(base+'/file?path=two.ts')).json();assert.equal(old.draft_version,100);
  const saved=await post(base+'/file',{...old,content:'export const two = 25;\n'});assert.equal(saved.statusCode,200,saved.body);
  assert.ok(saved.json().draft_version>100);
  assert.equal((await post(base+'/proposals',{conversation_id:conv.id})).statusCode,201);
  const fresh=(await get(base+'/file?path=two.ts')).json();
  const recreated=await post(base+'/file',{...fresh,content:'export const two = 26;\n'});assert.equal(recreated.statusCode,200,recreated.body);
  assert.ok(recreated.json().draft_version>saved.json().draft_version);
  assert.equal((await post(base+'/file',{...old,content:'legacy stale tab'})).statusCode,409);
 } finally { await migrated.close(); }
});
test('failed draft write rolls back cleanly and competing saves reject the stale one',async()=>{
 const opened=(await get(base+'/file?path=two.ts')).json();
 db.exec("CREATE TEMP TRIGGER editor_test_failure BEFORE UPDATE ON project_editor_drafts WHEN NEW.content='fixture write failure' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 try {
  assert.equal((await post(base+'/file',{...opened,content:'fixture write failure'})).statusCode,500);
  assert.equal((await get(base+'/file?path=two.ts')).json().content,opened.content);
 } finally { db.exec('DROP TRIGGER editor_test_failure'); }
 const results=await Promise.all(['A','B'].map(value=>post(base+'/file',{...opened,content:value})));
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
 const winner=results.findIndex(r=>r.statusCode===200);
 assert.equal((await get(base+'/file?path=two.ts')).json().content,['A','B'][winner]);
});
test('stale draft remains readable and explicit reconciliation preserves the human file',async()=>{
 const before=(await get(base+'/file?path=two.ts')).json();
 const oldContent=before.content;
 writeFileSync(join(repo,'two.ts'),'export const two = 200; // human\n');
 const conflicted=await get(base+'/file?path=two.ts');
 assert.equal(conflicted.statusCode,200,'conflict must expose saved work instead of stranding it');
 const state=conflicted.json();assert.equal(state.content,oldContent);assert.equal(state.conflict,true);
 assert.equal(state.current_content,'export const two = 200; // human\n');
 assert.equal(state.draft_original,'export const two = 2;\n');
 assert.equal((await post(base+'/file',{...state,content:'silent overwrite'})).statusCode,409);
 assert.equal((await post(base+'/proposals',{})).statusCode,409);
 const resolved=await post(base+'/file/reconcile',{...state,content:'export const two = 201; // human + draft\n'});
 assert.equal(resolved.statusCode,200,resolved.body);assert.ok(resolved.json().draft_version>state.draft_version);
 assert.equal((await post(base+'/file/reconcile',{...state,content:'stale resolution'})).statusCode,409);
 const after=(await get(base+'/file?path=two.ts')).json();assert.equal(after.conflict,false);
 assert.equal(after.content,'export const two = 201; // human + draft\n');
 const reopened=JSON.parse(execFileSync(process.execPath,['--input-type=module','--eval',`
  import Fastify from 'fastify';
  const {registerProjectEditorRoutes,draftDiff}=await import(${JSON.stringify(new URL('./project_routes.ts',import.meta.url).href)});
  const app=Fastify();registerProjectEditorRoutes(app);
  const result=await app.inject({method:'GET',url:${JSON.stringify(base+'/file?path=two.ts')}});
  process.stdout.write(result.body);await app.close();process.exit(0);
 `],{encoding:'utf8',timeout:10000}));
 assert.equal(reopened.content,after.content);assert.equal(reopened.conflict,false);assert.equal(reopened.draft_version,after.draft_version);
 assert.equal(readFileSync(join(repo,'two.ts'),'utf8'),'export const two = 200; // human\n');
 assert.equal((await post(base+'/proposals',{})).statusCode,409,'uncommitted human base cannot be proposed');
});
test('reconciliation rejects another disk change and a missing draft',async()=>{
 const state=(await get(base+'/file?path=two.ts')).json();
 writeFileSync(join(repo,'two.ts'),'export const two = 300; // later human\n');
 assert.equal((await post(base+'/file/reconcile',{...state,content:'stale disk overwrite'})).statusCode,409);
 const current=(await get(base+'/file?path=two.ts')).json();
 assert.equal(current.content,state.content);assert.equal(current.conflict,true);
 const untouched=(await get(base+'/file?path=one.ts')).json();
 assert.equal((await post(base+'/file/reconcile',{...untouched,content:'missing draft'})).statusCode,409);
});
test('proposal rejects a draft changed by another process before transaction lock',async()=>{
 const raceRepo=join(process.env.BOBY_PROJECTS_ROOT!,'proposal-race','repo');mkdirSync(raceRepo,{recursive:true});
 writeFileSync(join(raceRepo,'value.ts'),'export const value = 1;\n');
 for(const args of [['init','-q'],['add','value.ts'],['-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','fixture']])
  execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args],{cwd:raceRepo,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
 const raceProject=createProject('Proposal race',raceRepo,undefined,'proposal-race',raceRepo);
 const raceBase='/api/projects/'+raceProject.id+'/editor';
 const opened=(await get(raceBase+'/file?path=value.ts')).json();
 assert.equal((await post(raceBase+'/file',{...opened,content:'export const value = 2;\n'})).statusCode,200);
 const originalExec=db.exec;let interleaved=false;
 // Deterministic scheduling barrier: a real second server saves after the last
 // optimistic read and before this process acquires SQLite's writer lock.
 db.exec=function(sql:string){
  if(sql==='BEGIN IMMEDIATE'&&!interleaved){
   interleaved=true;
   const child=execFileSync(process.execPath,['--input-type=module','--eval',`
    import Fastify from 'fastify';
    const {registerProjectEditorRoutes,draftDiff}=await import(${JSON.stringify(new URL('./project_routes.ts',import.meta.url).href)});
    const app=Fastify();registerProjectEditorRoutes(app);
    const opened=(await app.inject({method:'GET',url:${JSON.stringify(raceBase+'/file?path=value.ts')}})).json();
    const saved=await app.inject({method:'POST',url:${JSON.stringify(raceBase+'/file')},payload:{...opened,content:'export const value = 3;\\n'}});
    process.stdout.write(JSON.stringify({status:saved.statusCode,result:saved.json()}));
    await app.close();process.exit(0);
   `],{encoding:'utf8',timeout:10000});
   assert.equal(JSON.parse(child).status,200,'the competing server must actually save');
  }
  return originalExec.call(db,sql);
 };
 try{
  const proposed=await post(raceBase+'/proposals',{});
  assert.equal(interleaved,true);
  assert.equal(proposed.statusCode,409,'superseded draft must not become a proposal');
  assert.equal((await get(raceBase+'/file?path=value.ts')).json().content,'export const value = 3;\n');
  assert.equal((await get(raceBase+'/proposals')).json().proposals.length,0);
  assert.equal(db.isTransaction,false,'refusal must release the transaction');
 }finally{db.exec=originalExec;}
});


test('diffs de fichiers vides et sans saut de ligne validés indépendamment par Git',()=>{
 const scratch=mkdtempSync(join(tmpdir(),'boby-editor-diff-'));
 try{
  for(const [original,content] of [['','nouveau\n'],['ancien\n',''],['ancien','nouveau'],['ancien','ancien\n'],['ancien\n','ancien']]){
   writeFileSync(join(scratch,'value.txt'),original);
   execFileSync('/usr/bin/git',['apply','--check','-'],{cwd:scratch,input:draftDiff({path:'value.txt',original,content})});
   assert.equal(readFileSync(join(scratch,'value.txt'),'utf8'),original);
  }
 }finally{rmSync(scratch,{recursive:true,force:true});}
});

test('arbre borné en profondeur et en volume, fichiers binaires et lecture excessive refusés',async()=>{
 const folder=join(repo,'tree-limits');mkdirSync(folder);
 try{
  let nested=folder;for(let i=0;i<14;i++){nested=join(nested,'nested');mkdirSync(nested);}
  writeFileSync(join(nested,'too-deep.txt'),'deep');
  writeFileSync(join(folder,'ignored.png'),'binary-extension');
  let result=await get(base+'/tree');assert.equal(result.statusCode,200);assert.doesNotMatch(result.body,/too-deep.txt|ignored.png/);
  writeFileSync(join(folder,'binary.txt'),Buffer.from([0,1,2]));
  assert.equal((await get(base+'/file?path=tree-limits/binary.txt')).statusCode,400);
  writeFileSync(join(folder,'large.txt'),'x'.repeat(1_000_001));
  assert.equal((await get(base+'/file?path=tree-limits/large.txt')).statusCode,413);
  for(let i=0;i<2001;i++)writeFileSync(join(folder,`file-${i}.txt`),'');
  result=await get(base+'/tree');assert.equal(result.statusCode,200);assert.equal(result.json().truncated,true);
 }finally{rmSync(folder,{recursive:true,force:true});}
});

test('corps incomplets et contenu excessif ne modifient pas le brouillon existant',async()=>{
 const state=(await get(base+'/file?path=two.ts')).json();
 for(const payload of [{...state,content:12},{...state,path:12},{...state,draft_version:1.5}])assert.equal((await post(base+'/file',payload)).statusCode,400);
 assert.equal((await post(base+'/file',{...state,content:'x'.repeat(1_000_001)})).statusCode,413);
 assert.equal((await get(base+'/file?path=two.ts')).json().content,state.content);
});

test('une proposition sans conversation conserve explicitement sa liaison nulle',async()=>{
 const target=join(process.env.BOBY_PROJECTS_ROOT!,'unbound-proposal','repo');mkdirSync(target,{recursive:true});writeFileSync(join(target,'value.txt'),'one\n');
 for(const args of [['init','-q'],['add','value.txt'],['-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','fixture']])execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args],{cwd:target,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
 const p=createProject('Unbound',target,undefined,'unbound-proposal',target), endpoint='/api/projects/'+p.id+'/editor';
 const state=(await get(endpoint+'/file?path=value.txt')).json();
 assert.equal((await post(endpoint+'/file',{...state,content:'two\n'})).statusCode,200);
 const response=await app.inject({method:'POST',url:endpoint+'/proposals'});assert.equal(response.statusCode,201,response.body);
 const proposals=(await get(endpoint+'/proposals')).json().proposals;assert.equal(proposals.length,1);assert.equal(proposals[0].conversation_id,null);
 assert.equal(proposals[0].verification,'unverified');assert.equal(readFileSync(join(target,'value.txt'),'utf8'),'one\n');
});

test('sauvegarde sans corps refusée sans altération du brouillon',async()=>{
 const before=(await get(base+'/file?path=two.ts')).json();
 const result=await app.inject({method:'POST',url:base+'/file'});
 assert.equal(result.statusCode,400);
 assert.deepEqual((await get(base+'/file?path=two.ts')).json(),before);
});


test('review25: dynamic route and Unicode paths are readable and produce real Git diffs',async()=>{
 const target=join(process.env.BOBY_PROJECTS_ROOT!,'dynamic-paths','repo');mkdirSync(target,{recursive:true});
 const g=(args:string[],input?:string)=>execFileSync('/usr/bin/git',args,{cwd:target,input,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
 g(['init','-q']);
 const paths=['app/[id]/page.tsx','app/(group)/[[...slug]]/page.tsx','src/écran + nom.ts','src/@slot/page.tsx'];
 for(const path of paths){mkdirSync(join(target,path,'..'),{recursive:true});writeFileSync(join(target,path),'export const value = 1;\n');}
 writeFileSync(join(target,'bad\tname.ts'),'forbidden');
 g(['add','.']);g(['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null','commit','-qm','fixture']);
 const p=createProject('Dynamic',target,undefined,'dynamic-paths',target),endpoint='/api/projects/'+p.id+'/editor';
 const listing=(await get(endpoint+'/tree')).json();
 for(const path of paths){
  assert.ok(JSON.stringify(listing.tree).includes(path),path);
  const response=await get(endpoint+'/file?path='+encodeURIComponent(path));assert.equal(response.statusCode,200,response.body);
  assert.equal((await post(endpoint+'/file',{...response.json(),content:'export const value = 2;\n'})).statusCode,200);
 }
 assert.ok(!JSON.stringify(listing.tree).includes('bad\\tname.ts'));
 const proposed=await post(endpoint+'/proposals',{});assert.equal(proposed.statusCode,201,proposed.body);
 g(['apply','--check','-'],proposed.json().patch.diff_text);
 for(const path of paths)assert.equal(readFileSync(join(target,path),'utf8'),'export const value = 1;\n');
});
