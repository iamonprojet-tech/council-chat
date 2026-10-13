import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const OUT=new URL('file://'+process.env.BOBY_PROOF_ROOT+'/');const earlier=JSON.parse(readFileSync(new URL('unified-ui-results.json',OUT)));
const {app}=await(await import('../../src/server/app.ts')).buildApp({port:31171,labIsolated:true,staticRoot:process.env.BOBY_WEB_DIST_DIR});
const checks=[];const check=(name,ok,evidence)=>{checks.push({name,ok,evidence});assert(ok,name);};
try{
 // Restart persistence uses the real Fastify handlers in a new process.
 // The browser suite independently covers HTTP; this probe needs no network.
 const origin='http://127.0.0.1:31171';
 const login=await app.inject({method:'POST',url:'/api/auth/login',headers:{origin},payload:{token:'local-autopsy-fixture-token-2026-10-11'}});
 assert.equal(login.statusCode,200);
 const cookie=String(login.headers['set-cookie']).match(/hermes_session=[^;]+/)[0];
 const base='/api/projects/'+earlier.project.id+'/editor';
 const read=await app.inject({method:'GET',url:base+'/proposals',headers:{origin,cookie}});const {proposals}=read.json();
 check('proposal and rejection survive new server process',proposals[0].id===earlier.proposals[0].id&&proposals[0].status==='rejected');
 const apply=await app.inject({method:'POST',url:'/api/patches/'+proposals[0].id+'/apply',headers:{origin,cookie},payload:{}});const error=apply.json();
 check('rejected proposal cannot be applied',apply.statusCode>=400,{status:apply.statusCode,error});
 const file=(await app.inject({method:'GET',url:base+'/file?path=one.ts',headers:{origin,cookie}})).json();check('repository preserved across restart and refused apply',file.content==='export const one = 1;\n');
}catch(e){checks.push({name:e.message,ok:false});process.exitCode=1;}
finally{await app.close();writeFileSync(new URL('restart-results.json',OUT),JSON.stringify({checks},null,2));}
process.exit(process.exitCode??0);
