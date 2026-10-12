import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
const OUT=new URL('file://'+process.env.BOBY_PROOF_ROOT+'/');
const origin='http://127.0.0.1:31172';let cookie='';let worker;
const results={started_at:new Date().toISOString(),transport:'real HTTP across distinct server processes with same fixture DB',checks:[]};
function check(name,ok,evidence){results.checks.push({name,ok,evidence});console.log(JSON.stringify({name,ok}));}
function providers(){return readFileSync(new URL('provider.jsonl',OUT),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}
async function start(model){worker=spawn(process.execPath,['tests/local-lab/approval-worker.mjs',model],{stdio:['ignore','pipe','pipe'],env:process.env});let log='';for(const s of [worker.stdout,worker.stderr])s.on('data',c=>{log+=c;appendFileSync(new URL('approval-worker.log',OUT),c);});await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('worker start timeout '+log)),10000);worker.stdout.on('data',()=>{if(log.includes('AUTOPSY_READY')){clearTimeout(timer);resolve();}});worker.once('error',error=>{clearTimeout(timer);reject(error);});worker.once('exit',(code,signal)=>{clearTimeout(timer);reject(new Error('worker exited before readiness: '+code+'/'+signal));});});return worker.pid;}
async function stop(){const child=worker;worker=null;if(!child||child.exitCode!==null||child.signalCode!==null)return;await new Promise(resolve=>{child.once('exit',resolve);child.kill('SIGTERM');});}
async function api(path,body,headers={}){const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,cookie,...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,headers:Object.fromEntries(r.headers),data:await r.json()};}
try{
 const pid1=await start('autopsy-local-v1');const login=await api('/api/auth/login',{token:'local-autopsy-fixture-token-2026-10-11'});cookie=login.headers['set-cookie'].match(/hermes_session=[^;]+/)[0];
 const paused=await api('/api/agentic/run',{goal:'APPROVAL_PROBE Vérifie une action de fixture.',test_mode:false,max_iterations:2});
 check('actual CLI tool request pauses in persisted run',paused.status===200&&paused.data.status==='needs_confirm',paused.data);
 if(paused.data.status!=='needs_confirm')throw new Error('pause prerequisite failed');
 const before=await api('/api/agentic/runs/'+paused.data.run_id);await stop();const pid2=await start('autopsy-local-v2');
 const after=await api('/api/agentic/runs/'+paused.data.run_id);
 check('pause survives real process restart and auth session persists',pid1!==pid2&&after.status===200&&after.data.run.status==='needs_confirm',{pid1,pid2,before:before.data.run,after:after.data.run});
 const wrong=await api('/api/agentic/runs/'+paused.data.run_id+'/approve',{decision:'approved'},{'x-boby-user':'other-fixture'});check('other logical user cannot approve',wrong.status===403,wrong);
 const pi=providers().length;const denied=await api('/api/agentic/runs/'+paused.data.run_id+'/approve',{});const calls=providers().slice(pi);
 check('empty approval body means denied, resume reaches terminal state',denied.status===200&&denied.data.decision==='denied'&&denied.data.status==='done',{response:denied.data,provider_events:calls});
 const detail=await api('/api/agentic/runs/'+paused.data.run_id);
 const resumed=calls.find(p=>p.event==='start');
 check('B12 regression: persisted driver model retained',detail.data.run.model==='autopsy-local-v1'&&resumed?.args.includes('autopsy-local-v1'),{persisted_model:detail.data.run.model,resumed_args:resumed?.args});
 const replay=await api('/api/agentic/runs/'+paused.data.run_id+'/approve',{decision:'approved'});check('second approval cannot replay terminal run',replay.status===400,replay);
 await stop();const pid3=await start('autopsy-local-v2');const durable=await api('/api/agentic/runs/'+paused.data.run_id);
 check('decision receipt survives second process restart',durable.status===200&&durable.data.run.approval_receipt?.decision==='denied',{pid3,run:durable.data.run,events:durable.data.events});
 const legacy=await api('/api/agentic/run',{goal:'APPROVAL_PROBE legacy identity refusal',test_mode:false,max_iterations:2});
 const sql=new DatabaseSync(process.env.BOBY_DB_PATH);
 const row=sql.prepare('SELECT confirm_id FROM agentic_runs WHERE id=?').get(legacy.data.run_id);
 sql.prepare('UPDATE agentic_runs SET driver_identity_json=NULL WHERE id=?').run(legacy.data.run_id);
 const beforeConfirm=sql.prepare('SELECT status FROM tools_pending_confirm WHERE id=?').get(row.confirm_id);
 const legacyResult=await api('/api/agentic/runs/'+legacy.data.run_id+'/approve',{decision:'approved'});
 const afterConfirm=sql.prepare('SELECT status FROM tools_pending_confirm WHERE id=?').get(row.confirm_id);
 check('legacy identity refuses before consuming approval',legacyResult.status===409&&beforeConfirm.status===afterConfirm.status,{legacyResult,beforeConfirm,afterConfirm});
 sql.close();
}catch(e){results.fatal={message:e.message,stack:e.stack};console.error(e);process.exitCode=1;}
finally{await stop();results.finished_at=new Date().toISOString();writeFileSync(new URL('approval-results.json',OUT),JSON.stringify(results,null,2));}
process.exit(process.exitCode??(results.checks.every(x=>x.ok)?0:1));
