import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const OUT=new URL('file://'+process.env.BOBY_PROOF_ROOT+'/');
const {app}=await (await import('../../src/server/app.ts')).buildApp({port:31171,labIsolated:true,staticRoot:process.env.BOBY_WEB_DIST_DIR});
const origin='http://127.0.0.1:31171';let cookie='';const checks=[];
async function api(path,body){const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,cookie,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};}
const providers=()=>{try{return readFileSync(new URL('provider.jsonl',OUT),'utf8').split('\n').filter(Boolean).map(JSON.parse);}catch{return[];}};
function check(name,ok,evidence){checks.push({name,ok,evidence});console.log(JSON.stringify({name,ok}));}
try{
 await app.listen({host:'127.0.0.1',port:31171});
 const login=await api('/api/auth/login',{token:'local-autopsy-fixture-token-2026-10-11'});cookie=login.cookie.match(/hermes_session=[^;]+/)[0];
 const before=(await api('/api/media/budget')).data.budget;
 const unavailable=await api('/api/media/generate',{model_id:'fal.flux-2',prompt:'Blue fixture'});
 const after=(await api('/api/media/budget')).data.budget;
 check('B04 missing provider refuses without debit or fake delivery',unavailable.status===503&&before.spent_today_usd===after.spent_today_usd,{unavailable,before,after});
 const invalid=await api('/api/media/generate',{model_id:'nonexistent-fixture',prompt:'fixture'});check('invalid media model rejected',invalid.status===404,invalid);
 process.env.BOBY_MEDIA_TEST_MOCK='1';
 const simulated=await api('/api/media/generate',{model_id:'fal.flux-2',prompt:'Explicit simulation'});const g=simulated.data.generation;
 const download=await api('/api/media/'+g?.id+'/download');
 check('explicit media simulation labelled and never delivered',g?.status==='simulated'&&g.cost_usd===0&&g.output_path===null&&download.status===409,{simulated,download});
 delete process.env.BOBY_MEDIA_TEST_MOCK;
 const pi=providers().length;
 const dry=await api('/api/agentic/run',{goal:'DRY_RUN_PROBE',test_mode:true,max_iterations:1});
 check('B05 dry run makes zero provider invocations',dry.status===200&&dry.data.simulation===true&&dry.data.model==='simulation:local'&&providers().length===pi,{dry,provider_invocations:providers().length-pi});
 process.env.BOBY_AGENTIC_DRIVER='openrouter';delete process.env.OPENROUTER_API_KEY;
 const noKey=await api('/api/agentic/run',{goal:'DRY_RUN_WITH_NO_KEY',test_mode:true,max_iterations:1});
 check('simulation independent of configured provider and credentials',noKey.status===200&&noKey.data.simulation===true&&providers().length===pi,noKey);
}finally{await app.close();writeFileSync(new URL('media-dry-results.json',OUT),JSON.stringify({checks},null,2));}
assert(checks.every(c=>c.ok));
