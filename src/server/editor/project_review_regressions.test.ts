import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import Fastify from 'fastify';
const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'boby-editor-review-')));
process.env.BOBY_PROJECTS_ROOT=join(root,'projects');process.env.BOBY_DB_PATH=join(root,'db.sqlite');
const {createProject,db}=await import('../db.ts');
const {registerProjectEditorRoutes}=await import('./project_routes.ts');
const app=Fastify();registerProjectEditorRoutes(app);
after(async()=>{await app.close();db.close();fs.rmSync(root,{recursive:true,force:true});});
let number=0;
function fixture(){
 const slug='review-'+(++number),repo=join(process.env.BOBY_PROJECTS_ROOT!,slug,'repo');fs.mkdirSync(join(repo,'src'),{recursive:true});
 fs.writeFileSync(join(repo,'src','sample.ts'),'export const value = 1;\n');
 const git=(...args:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args],{cwd:repo,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).toString().trim();
 git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','fixture');
 const project=createProject(slug,repo,undefined,slug,repo),base='/api/projects/'+project.id+'/editor';
 const outside=join(root,'outside-'+number);fs.mkdirSync(outside);fs.writeFileSync(join(outside,'sample.ts'),'OUTSIDE_FIXTURE_DO_NOT_READ');fs.writeFileSync(join(outside,'outside-marker.ts'),'fixture');
 return {repo,base,outside,project,git};
}
for(const phase of ['before-final-open','before-parent-open'] as const){
 test('review HIGH: directory swap '+phase+' never exposes outside text',async(t)=>{
  const f=fixture(),open=fs.openSync;let swapped=false;
  const hook=t.mock.method(fs,'openSync',(...args:Parameters<typeof fs.openSync>)=>{
   const path=String(args[0]);
   const target=phase==='before-final-open'?path.endsWith('/sample.ts'):path.endsWith('/src');
   if(!swapped&&target){swapped=true;fs.renameSync(join(f.repo,'src'),join(f.repo,'src-original'));fs.symlinkSync(f.outside,join(f.repo,'src'));}
   return open(...args);
  });syncBuiltinESMExports();
  let response;
  try{response=await app.inject({method:'GET',url:f.base+'/file?path=src/sample.ts'});}finally{hook.mock.restore();syncBuiltinESMExports();}
  // Older implementation does not open parent directories; the final-open case is the original reproducer.
  if(phase==='before-final-open')assert.equal(swapped,true);
  assert.ok(!response.body.includes('OUTSIDE_FIXTURE_DO_NOT_READ'),response.body);
  assert.ok([200,400,409].includes(response.statusCode),response.body);
  if(response.statusCode===200)assert.equal(response.json().content,'export const value = 1;\n');
 });
}
test('directory tree swap never exposes outside filenames',async(t)=>{
 const f=fixture(),read=fs.readdirSync;let swapped=false;
 const hook=t.mock.method(fs,'readdirSync',(...args:Parameters<typeof fs.readdirSync>)=>{
  const path=String(args[0]);
  if(!swapped&&(path.endsWith('/src')||(path.startsWith('/proc/self/fd/')&&fs.realpathSync(path)===join(f.repo,'src')))){
   swapped=true;fs.renameSync(join(f.repo,'src'),join(f.repo,'src-original'));fs.symlinkSync(f.outside,join(f.repo,'src'));
  }
  return read(...args);
 });syncBuiltinESMExports();
 let response;try{response=await app.inject({method:'GET',url:f.base+'/tree'});}finally{hook.mock.restore();syncBuiltinESMExports();}
 assert.equal(swapped,true);assert.ok(!response.body.includes('outside-marker.ts'),response.body);assert.ok([200,400,409].includes(response.statusCode));
});
for(const mutation of ['deleted','renamed','symlink'] as const){
 test('review MEDIUM: '+mutation+' source keeps draft discoverable and recoverable after restart',async()=>{
  const f=fixture(),url=f.base+'/file?path=src/sample.ts';
  const opened=(await app.inject({method:'GET',url})).json();
  const saved=await app.inject({method:'POST',url:f.base+'/file',payload:{...opened,content:'export const value = 42; // saved work\n'}});assert.equal(saved.statusCode,200);
  if(mutation==='renamed')fs.renameSync(join(f.repo,'src/sample.ts'),join(f.repo,'src/renamed.ts'));
  else fs.unlinkSync(join(f.repo,'src/sample.ts'));
  if(mutation==='symlink')fs.symlinkSync(join(f.outside,'sample.ts'),join(f.repo,'src/sample.ts'));
  const replacement=Fastify();registerProjectEditorRoutes(replacement);
  try{
   const tree=await replacement.inject({method:'GET',url:f.base+'/tree'});assert.equal(tree.statusCode,200);
   const response=await replacement.inject({method:'GET',url});assert.equal(response.statusCode,200,response.body);
   assert.deepEqual(tree.json().draft_paths,['src/sample.ts']);
   const recovery=response.json();assert.equal(recovery.content,'export const value = 42; // saved work\n');assert.equal(recovery.source_unavailable,true);assert.equal(recovery.conflict,true);assert.equal(recovery.current_content,null);assert.equal(recovery.draft_original,opened.content);assert.equal(recovery.draft_version,saved.json().draft_version);
   for(const endpoint of ['/file','/file/reconcile','/proposals'])assert.ok((await replacement.inject({method:'POST',url:f.base+endpoint,payload:{...recovery,content:'must not replace draft'}})).statusCode>=400);
   assert.equal((await replacement.inject({method:'GET',url})).json().content,recovery.content);
   assert.equal((await replacement.inject({method:'GET',url:f.base+'/proposals'})).json().proposals.length,0);
   if(mutation==='symlink')fs.unlinkSync(join(f.repo,'src/sample.ts'));
   fs.writeFileSync(join(f.repo,'src/sample.ts'),opened.content);
   const restored=(await replacement.inject({method:'GET',url})).json();assert.equal(restored.conflict,false);assert.equal(restored.content,recovery.content);
  }finally{await replacement.close();}
 });
}

test('unsupported platform refuses reading before opening repository content',async()=>{
 const f=fixture(),platform=Object.getOwnPropertyDescriptor(process,'platform')!;
 Object.defineProperty(process,'platform',{value:'unsupported',configurable:true});
 try{const r=await app.inject({method:'GET',url:f.base+'/file?path=src/sample.ts'});assert.equal(r.statusCode,409);assert.match(r.json().message,/sécurisée indisponible/);assert.equal((await app.inject({method:'GET',url:f.base+'/tree'})).statusCode,409);}
 finally{Object.defineProperty(process,'platform',platform);}
});
test('Darwin opening policy requests NOFOLLOW_ANY without incompatible NOFOLLOW',async(t)=>{
 const f=fixture(),platform=Object.getOwnPropertyDescriptor(process,'platform')!,open=fs.openSync;let observed=false;
 Object.defineProperty(process,'platform',{value:'darwin',configurable:true});
 const hook=t.mock.method(fs,'openSync',(...args:Parameters<typeof fs.openSync>)=>{
  if(String(args[0])===join(f.repo,'src/sample.ts')){
   observed=true;assert.equal(typeof args[1],'number');const flags=args[1] as number;
   assert.ok(flags&0x20000000);assert.equal(flags&fs.constants.O_NOFOLLOW,0);
   // The Linux unit fixture checks the requested policy, not Darwin kernel behavior.
  }
  if(platform.value!=='darwin'&&typeof args[1]==='number'&&(args[1]&0x20000000))args[1]=(args[1]&~0x20000000)|fs.constants.O_NOFOLLOW;
  return open(...args);
 });syncBuiltinESMExports();
 const darwin=Fastify();
 try{
  const module=await import(new URL('./project_routes.ts?darwin-policy-fixture',import.meta.url).href);module.registerProjectEditorRoutes(darwin);
  const r=await darwin.inject({method:'GET',url:f.base+'/file?path=src/sample.ts'});assert.equal(r.statusCode,200,r.body);assert.equal(observed,true);assert.equal(r.json().content,'export const value = 1;\n');
  const tree=await darwin.inject({method:'GET',url:f.base+'/tree'});assert.equal(tree.statusCode,200,tree.body);assert.ok(tree.json().tree.length>0);
  const parent=join(f.repo,'..'),saved=parent+'-policy-saved';fs.mkdirSync(join(f.outside,'repo'),{recursive:true});fs.writeFileSync(join(f.outside,'repo','outside-root-marker.ts'),'outside');
  const read=fs.readdirSync;let swapped=false;const race=t.mock.method(fs,'readdirSync',(...args:Parameters<typeof fs.readdirSync>)=>{if(!swapped&&String(args[0])===f.repo){swapped=true;fs.renameSync(parent,saved);fs.symlinkSync(f.outside,parent)}return read(...args)});syncBuiltinESMExports();
  try{const result=await darwin.inject({method:'GET',url:f.base+'/tree'});assert.equal(swapped,true);assert.equal(result.statusCode,409,result.body);assert.ok(!result.body.includes('outside-root-marker.ts'))}finally{race.mock.restore();syncBuiltinESMExports();if(swapped){fs.unlinkSync(parent);fs.renameSync(saved,parent)}}
 }finally{hook.mock.restore();syncBuiltinESMExports();Object.defineProperty(process,'platform',platform);await darwin.close();}
});
test('missing and malformed paths stay refused without returning draft data',async()=>{
 const f=fixture();for(const query of ['', '?path=../sample.ts','?path=.env','?path=absent.ts'])assert.equal((await app.inject({method:'GET',url:f.base+'/file'+query})).statusCode,400);
});


test('proposal only consumes changed drafts and preserves an unchanged orphan',async()=>{
 const f=fixture(),url=f.base+'/file?path=src/sample.ts';
 fs.writeFileSync(join(f.repo,'other.ts'),'other\n');f.git('add','other.ts');f.git('-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','second file');
 const originalHead=f.git('rev-parse','HEAD');
 const original=(await app.inject({method:'GET',url})).json();
 assert.equal((await app.inject({method:'POST',url:f.base+'/file',payload:original})).statusCode,200);
 fs.unlinkSync(join(f.repo,'src/sample.ts'));
 const other=(await app.inject({method:'GET',url:f.base+'/file?path=other.ts'})).json();
 assert.equal((await app.inject({method:'POST',url:f.base+'/file',payload:{...other,content:'modified\n'}})).statusCode,200);
 const proposed=await app.inject({method:'POST',url:f.base+'/proposals',payload:{}});assert.equal(proposed.statusCode,201,proposed.body);
 assert.doesNotMatch(proposed.json().patch.diff_text,/sample.ts/);
 const restarted=Fastify();registerProjectEditorRoutes(restarted);
 try{
  const retained=await restarted.inject({method:'GET',url});assert.equal(retained.statusCode,200,retained.body);assert.equal(retained.json().content,original.content);assert.equal(retained.json().source_unavailable,true);
  assert.deepEqual((await restarted.inject({method:'GET',url:f.base+'/tree'})).json().draft_paths,['src/sample.ts']);
  assert.equal(f.git('rev-parse','HEAD'),originalHead);assert.equal(fs.readFileSync(join(f.repo,'other.ts'),'utf8'),'other\n');
 }finally{await restarted.close();}
});

for(const level of ['project','projects'] as const)for(const endpoint of ['/file?path=src/sample.ts','/tree']){
 test('root ancestor '+level+' replacement before open refuses outside '+endpoint,async(t)=>{
  const f=fixture(),parent=join(f.repo,level==='project'?'..':'../..'),saved=parent+'-saved-'+number;
  const outsideRepo=level==='project'?join(f.outside,'repo'):join(f.outside,f.project.slug!,'repo');
  fs.mkdirSync(join(outsideRepo,'src'),{recursive:true});fs.writeFileSync(join(outsideRepo,'src/sample.ts'),'OUTSIDE_ROOT_ANCHOR');fs.writeFileSync(join(outsideRepo,'outside-root-marker.ts'),'outside');fs.cpSync(join(f.repo,'.git'),join(outsideRepo,'.git'),{recursive:true});
  const open=fs.openSync;let swapped=false;
  const hook=t.mock.method(fs,'openSync',(...args:Parameters<typeof fs.openSync>)=>{
   const path=String(args[0]);let canonical=path;
   if(path.startsWith('/proc/self/fd/'))canonical=join(fs.realpathSync(join(path,'..')),path.split('/').at(-1)!);
   if(!swapped&&(canonical===f.repo||canonical===parent||canonical===join(f.repo,'src/sample.ts'))){swapped=true;fs.renameSync(parent,saved);fs.symlinkSync(f.outside,parent)}
   return open(...args);
  });syncBuiltinESMExports();
  let response;try{response=await app.inject({method:'GET',url:f.base+endpoint})}finally{
   hook.mock.restore();syncBuiltinESMExports();if(swapped){fs.unlinkSync(parent);fs.renameSync(saved,parent)}
  }
  assert.equal(swapped,true);assert.ok(!response.body.includes('OUTSIDE_ROOT_ANCHOR')&&!response.body.includes('outside-root-marker.ts'),response.body);
  assert.ok([200,400,409].includes(response.statusCode),response.body);
 });
}
for(const restoreEarly of [false,true])test('parent substitution after directory opening cannot leak tree entries; restore='+restoreEarly,async(t)=>{
 const f=fixture(),parent=join(f.repo,'..'),saved=parent+'-saved-'+number;
 const outsideRepo=join(f.outside,'repo');fs.mkdirSync(outsideRepo,{recursive:true});fs.writeFileSync(join(outsideRepo,'outside-root-marker.ts'),'outside');
 const read=fs.readdirSync;let swapped=false;
 const hook=t.mock.method(fs,'readdirSync',(...args:Parameters<typeof fs.readdirSync>)=>{
  const path=String(args[0]);if(!swapped&&(path===f.repo||(path.startsWith('/proc/self/fd/')&&fs.realpathSync(path)===f.repo))){swapped=true;fs.renameSync(parent,saved);fs.symlinkSync(f.outside,parent);const entries=read(...args);if(restoreEarly){fs.unlinkSync(parent);fs.renameSync(saved,parent)}return entries}
  return read(...args);
 });syncBuiltinESMExports();
 let response;try{response=await app.inject({method:'GET',url:f.base+'/tree'})}finally{hook.mock.restore();syncBuiltinESMExports();if(swapped&&!restoreEarly){fs.unlinkSync(parent);fs.renameSync(saved,parent)}}
 assert.equal(swapped,true);assert.ok(!response.body.includes('outside-root-marker.ts'),response.body);assert.ok([200,400,409].includes(response.statusCode),response.body);
});

test('review candidate13: full unchanged draft quota can be released explicitly without writing the repo',async()=>{
 const f=fixture();
 for(let i=0;i<21;i++)fs.writeFileSync(join(f.repo,`quota-${i}.ts`),`export const value=${i};\n`);
 f.git('add','.');f.git('-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','quota fixture');
 const head=f.git('rev-parse','HEAD');let first:any;
 for(let i=0;i<20;i++){
  const opened=(await app.inject({method:'GET',url:f.base+`/file?path=quota-${i}.ts`})).json();
  const saved=await app.inject({method:'POST',url:f.base+'/file',payload:opened});assert.equal(saved.statusCode,200,saved.body);
  if(i===0)first={path:opened.path,draft_version:saved.json().draft_version};
 }
 const next=(await app.inject({method:'GET',url:f.base+'/file?path=quota-20.ts'})).json();
 assert.equal((await app.inject({method:'POST',url:f.base+'/file',payload:next})).statusCode,413);
 assert.equal((await app.inject({method:'POST',url:f.base+'/proposals',payload:{}})).statusCode,409);
 const discarded=await app.inject({method:'POST',url:f.base+'/file/discard',payload:first});
 assert.equal(discarded.statusCode,200,discarded.body);
 assert.equal((await app.inject({method:'POST',url:f.base+'/file',payload:next})).statusCode,200);
 assert.equal((await app.inject({method:'GET',url:f.base+'/tree'})).json().draft_paths.length,20);
 assert.equal(f.git('rev-parse','HEAD'),head);assert.equal(f.git('status','--porcelain'),'');
});

test('discard requires the exact current draft version and preserves a newer or foreign draft',async()=>{
 const f=fixture(),other=fixture();
 const opened=(await app.inject({method:'GET',url:f.base+'/file?path=src/sample.ts'})).json();
 const first=(await app.inject({method:'POST',url:f.base+'/file',payload:{...opened,content:'saved first'}})).json();
 const second=(await app.inject({method:'POST',url:f.base+'/file',payload:{...opened,content:'saved newer',draft_version:first.draft_version}})).json();
 assert.equal((await app.inject({method:'POST',url:f.base+'/file/discard'})).statusCode,400);
 for(const payload of [{},{path:'../bad',draft_version:second.draft_version},{path:opened.path,draft_version:0},{path:opened.path,draft_version:'2'}])
  assert.equal((await app.inject({method:'POST',url:f.base+'/file/discard',payload})).statusCode,400);
 for(const [base,version] of [[f.base,first.draft_version],[other.base,second.draft_version]] as const)
  assert.equal((await app.inject({method:'POST',url:base+'/file/discard',payload:{path:opened.path,draft_version:version}})).statusCode,409);
 assert.equal((await app.inject({method:'GET',url:f.base+'/file?path='+opened.path})).json().content,'saved newer');
 fs.unlinkSync(join(f.repo,opened.path));
 const removed=await app.inject({method:'POST',url:f.base+'/file/discard',payload:{path:opened.path,draft_version:second.draft_version}});
 assert.equal(removed.statusCode,200,removed.body);
 assert.equal((await app.inject({method:'GET',url:f.base+'/file?path='+opened.path})).statusCode,400);
 assert.equal((await app.inject({method:'POST',url:f.base+'/file/discard',payload:{path:opened.path,draft_version:second.draft_version}})).statusCode,409);
 fs.writeFileSync(join(f.repo,opened.path),opened.content);
 const recreated=await app.inject({method:'POST',url:f.base+'/file',payload:{...opened,content:'new saved draft'}});assert.equal(recreated.statusCode,200);
 assert.ok(recreated.json().draft_version>second.draft_version);
 assert.equal((await app.inject({method:'POST',url:f.base+'/file/discard',payload:{path:opened.path,draft_version:second.draft_version}})).statusCode,409);
});


test('review28: unreadable directory cannot hide a saved draft after route restart',async()=>{
 const f=fixture(),url=f.base+'/file?path=src/sample.ts';
 const opened=(await app.inject({method:'GET',url})).json();
 const content='export const value = 142; // recoverable saved work\n';
 const saved=await app.inject({method:'POST',url:f.base+'/file',payload:{...opened,content}});
 assert.equal(saved.statusCode,200,saved.body);
 fs.chmodSync(join(f.repo,'src'),0);
 const replacement=Fastify();registerProjectEditorRoutes(replacement);
 try{
  const tree=await replacement.inject({method:'GET',url:f.base+'/tree'});
  assert.equal(tree.statusCode,200,tree.body);
  assert.deepEqual(tree.json().tree,[]);
  assert.deepEqual(tree.json().draft_paths,['src/sample.ts']);
  assert.match(tree.json().tree_error,/indisponible/);
  const recovery=await replacement.inject({method:'GET',url});
  assert.equal(recovery.statusCode,200,recovery.body);
  assert.equal(recovery.json().content,content);
  assert.equal(recovery.json().source_unavailable,true);
  for(const endpoint of ['/file','/file/reconcile','/proposals']){
   const response=await replacement.inject({method:'POST',url:f.base+endpoint,payload:{...recovery.json<Record<string,unknown>>(),content:'must not overwrite'}});
   assert.ok(response.statusCode>=400,response.body);
  }
  assert.equal((await replacement.inject({method:'GET',url})).json().content,content);
 }finally{fs.chmodSync(join(f.repo,'src'),0o755);await replacement.close();}
 assert.equal(fs.readFileSync(join(f.repo,'src/sample.ts'),'utf8'),opened.content);
 const restored=await app.inject({method:'GET',url:f.base+'/tree'});
 assert.equal(restored.statusCode,200);assert.equal(restored.json().tree_error,undefined);
 assert.ok(restored.json().tree.length>0);
});


for(const kind of ['too-large','binary'] as const)test('review28 policy: '+kind+' source retains recoverable draft without authorizing writes',async()=>{
 const f=fixture(),path=join(f.repo,'src/sample.ts'),url=f.base+'/file?path=src/sample.ts';
 const original=fs.readFileSync(path,'utf8'),opened=(await app.inject({method:'GET',url})).json();
 const content='export const value = 143; // recovery policy\n';
 assert.equal((await app.inject({method:'POST',url:f.base+'/file',payload:{...opened,content}})).statusCode,200);
 const changed=kind==='too-large'?Buffer.alloc(1024*1024+1,65):Buffer.from([0xff,0xfe,0xfd]);fs.writeFileSync(path,changed);
 const response=await app.inject({method:'GET',url});assert.equal(response.statusCode,200,response.body);
 assert.equal(response.json().source_unavailable,true);assert.equal(response.json().content,content);assert.equal(response.json().current_content,null);
 for(const endpoint of ['/file','/file/reconcile','/proposals'])assert.ok((await app.inject({method:'POST',url:f.base+endpoint,payload:{...opened,content:'must not write'}})).statusCode>=400);
 assert.deepEqual(fs.readFileSync(path),changed);
 fs.writeFileSync(path,original);
 const recovered=await app.inject({method:'GET',url});assert.equal(recovered.json().conflict,false);assert.equal(recovered.json().content,content);
});
