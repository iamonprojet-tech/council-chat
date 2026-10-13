import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {mkdtempSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {mock,test} from 'node:test';
import {fileURLToPath} from 'node:url';
const scenario=process.env.BOBY_EDITOR_CLEANUP_SCENARIO;
const scenarios=['success-missing','failure-missing','success-denied','failure-denied','disappears-before-remove','foreign-canonical','clone-failure'];
if(!scenario){
 for(const name of scenarios)test('review28 cleanup: '+name,()=>{
  const child=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(import.meta.url)],{env:{...process.env,BOBY_EDITOR_CLEANUP_SCENARIO:name},encoding:'utf8',timeout:20_000});
  assert.equal(child.status,0,child.stdout+'\n'+child.stderr);
 });
}else{
 assert.ok(scenarios.includes(scenario));
 test('cleanup preserves outcome and releases project lock: '+scenario,async(t)=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'boby-editor-cleanup-'))),projects=join(root,'projects'),target=join(root,'target');
  mkdirSync(projects);mkdirSync(target);
  const originalRealpath=fs.realpathSync,originalRemove=fs.rmSync;
  let owned='',workspace='',created=0,clones=0,removed=0;
  const warnings:Array<Record<string,unknown>>=[];
  const base='a'.repeat(40),diff='unit-fixture-only',source={id:'source',project_id:'project',diff_text:diff,status:'pending',verification:'unverified',base_ref:base,title:'fixture'};
  const completed={id:'verified-unit-fixture',verification:'verified'};
  const module=(path:string,namedExports:Record<string,unknown>)=>mock.module(new URL('../../src/server/'+path,import.meta.url).href,{namedExports});
  module('db.ts',{db:{prepare:(sql:string)=>({get:()=>sql.includes('snapshot_sha256')?{snapshot_sha256:createHash('sha256').update(diff).digest('hex')}:undefined})},getPatchProposal:()=>source});
  module('engine/workspace_context.ts',{ensureEngineWorkspace:async({runId}:{runId:string})=>{
   clones++;if(scenario==='clone-failure')throw new Error('fixture clone failure');
   owned=resolve(projects,'.engine-runs',runId);workspace=join(owned,'repo');mkdirSync(workspace,{recursive:true});
   return {repoPath:workspace,targetRepoPath:target,baseRef:base};
  }});
  module('engine/verify_step.ts',{runWorkspaceVerify:async()=>{
   if(scenario.endsWith('-missing'))originalRemove(owned,{recursive:true});
   return {ran:true,ok:!scenario.startsWith('failure-'),isolated:true,summary:'fixture test result',command:'fixture'};
  }});
  module('jobs/docker-sandbox.ts',{runInSandbox:async()=>({exitCode:0,signal:null,error:null,timedOut:false,cancelled:false,transportUnknown:false})});
  module('jobs/deploy.ts',{collectTrustedWorkspaceDiff:()=>diff});
  module('projects/patch_verification.ts',{createVerifiedPatchProposal:()=>{created++;return completed;}});
  module('projects/workspace.ts',{PROJECTS_ROOT:projects,runWorkspaceBootstrapGit:async()=>({stdout:base})});
  module('logger.ts',{log:(_kind:string,data:Record<string,unknown>)=>warnings.push(data)});
  const realpath=t.mock.method(fs,'realpathSync',((path:fs.PathLike,...args:unknown[])=>{
   if(String(path)===owned&&scenario==='foreign-canonical')return target;
   return (originalRealpath as (...args:unknown[])=>unknown)(path,...args);
  }) as typeof fs.realpathSync);
  const remove=t.mock.method(fs,'rmSync',((path:fs.PathLike,options:fs.RmOptions)=>{
   if(String(path)===owned){
    removed++;
    if(scenario.endsWith('-denied'))throw Object.assign(new Error('fixture cleanup denied'),{code:'EACCES'});
    if(scenario==='disappears-before-remove')originalRemove(path,{recursive:true,force:true});
   }
   return originalRemove(path,options);
  }) as typeof fs.rmSync);
  syncBuiltinESMExports();
  try{
   const {verifyEditorProposal,EditorVerificationError}=await import('../../src/server/editor/verify_proposal.ts');
   for(let attempt=0;attempt<2;attempt++){
    if(scenario==='clone-failure')await assert.rejects(verifyEditorProposal('project','source',()=>target),/fixture clone failure/);
    else if(scenario.startsWith('failure-'))await assert.rejects(verifyEditorProposal('project','source',()=>target),(error:unknown)=>error instanceof EditorVerificationError&&error.message==='Vérification échouée : fixture test result');
    else {const result=await verifyEditorProposal('project','source',()=>target);assert.equal(result.patch,completed);assert.equal(result.applied,false);}
   }
   assert.equal(clones,2,'cleanup must release the project lock after either outcome');
   assert.equal(created,scenario.startsWith('failure-')||scenario==='clone-failure'?0:2);
   assert.equal(warnings.length,scenario.endsWith('-denied')?2:0);
   for(const entry of warnings){assert.equal(entry.error_code,'EACCES');assert.equal(entry.code,'editor.verification.cleanup_failed');assert.doesNotMatch(JSON.stringify(entry),new RegExp(root));}
   if(scenario==='foreign-canonical'){assert.equal(removed,0);assert.ok(fs.existsSync(target));}
  }finally{realpath.mock.restore();remove.mock.restore();syncBuiltinESMExports();originalRemove(root,{recursive:true,force:true});}
 });
}
