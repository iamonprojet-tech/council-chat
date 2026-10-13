import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import net from 'node:net';
import WebSocket from 'ws';
const OUT=new URL('file://'+process.env.BOBY_PROOF_ROOT+'/');
const fixtures=JSON.parse(readFileSync(new URL('fixtures.json',OUT)));
const origin='http://127.0.0.1:31171';
const results={started_at:new Date().toISOString(),node:process.version,transport:'real TCP HTTP and WebSocket',provider:'deterministic local CLI fixture',checks:[],journeys:[]};
function check(name,ok,evidence){results.checks.push({name,ok,evidence}); console.log(JSON.stringify({name,ok}));}
let cookie='';
async function api(path,body,headers={}) {
 const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,cookie,...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
 const txt=await r.text(); let data;try{data=JSON.parse(txt);}catch{data=txt;}
 return {status:r.status,headers:Object.fromEntries(r.headers),data};
}
function providers(){try{return readFileSync(new URL('provider.jsonl',OUT),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}catch{return [];}}
async function journey(name,conversationId,mode,text,stop=false,extra={}) {
 const ws=new WebSocket(origin.replace('http','ws')+'/ws',{headers:{cookie,origin}});
 const events=[]; let stopped=false; const started=Date.now(); const pi=providers().length;
 await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
 const done=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('timeout '+name)),16000);
  ws.on('message',raw=>{let e;try{e=JSON.parse(raw);}catch{return;}
   events.push({ms:Date.now()-started,...e});
   if(stop&&!stopped&&e.type==='message.created'&&e.message?.role==='assistant') {
    stopped=true;if(name==='concurrent-turn')ws.send(JSON.stringify({type:'send',conversationId,mode,text:'CONCURRENT_DUPLICATE_MUST_NOT_RUN',participantIds:['claude']}));setTimeout(()=>{events.push({ms:Date.now()-started,type:'TEST.stop.sent'});ws.send(JSON.stringify({type:'stop',conversationId}));},450);
   }
   if((e.type==='turn.complete'&&!stop||e.type==='discussion.stopped'&&stop)&&e.conversationId===conversationId){clearTimeout(timer);resolve();}
  });
 });
 ws.send(JSON.stringify({type:'send',conversationId,mode,text,participantIds:['claude'],maxRounds:1,...extra}));
 try{await done;}finally{ws.close();}
 const p=providers().slice(pi); const j={name,conversationId,mode,events,providers:p,duration_ms:Date.now()-started}; results.journeys.push(j); return j;
}
let app;
try {
 let blocked=false;try{readFileSync('/Users/sami/.codex/.chatgpt-projects/g-p-6a7b5b36345c8191b2c75f63902f83e4/boby-tech-20260917/candidate/package.json');}catch(e){blocked=e.code==='EPERM';}
 check('confinement: original source under .codex unreadable',blocked);
 const outbound=await new Promise(resolve=>{const s=net.connect({host:'192.0.2.1',port:443});s.on('error',e=>resolve(e.code));s.setTimeout(1200,()=>{s.destroy();resolve('timeout');});s.on('connect',()=>{s.destroy();resolve('UNEXPECTED_CONNECTED');});});
 check('confinement: outbound denied by OS',outbound==='EPERM'||outbound==='EACCES',{error:outbound});
 ({app}=await (await import('../../src/server/app.ts')).buildApp({port:31171,labIsolated:true,staticRoot:process.env.BOBY_WEB_DIST_DIR}));
 await app.listen({host:'127.0.0.1',port:31171});
 const unauth=await api('/api/conversations');check('HTTP without auth rejected',unauth.status===401,{status:unauth.status});
 const login=await api('/api/auth/login',{token:'local-autopsy-fixture-token-2026-10-11'});
 cookie=(login.headers['set-cookie']??'').match(/hermes_session=[^;]+/)?.[0]??'';
 check('fixture login',login.status===200&&cookie.length>0,{status:login.status}); assert(cookie);
 const wrongOrigin=await api('/api/conversations',{title:'must reject'},{origin:'https://fixture.invalid'});
 check('foreign browser Origin rejected',wrongOrigin.status===403,{status:wrongOrigin.status});
 const direct=await journey('context-direct',fixtures.direct.id,'direct','CONTEXT_DIRECT_PROBE Rappelle la couleur choisie précédemment.');
 const agent=await journey('context-agentique',fixtures.agentique.id,'agentique','CONTEXT_AGENT_PROBE Rappelle la couleur choisie précédemment.');
 const dp=direct.providers.find(p=>p.event==='start');const ap=agent.providers.find(p=>p.event==='start');
 check('B01 regression: history retained across modes',!!dp?.input.includes('HISTORY_MARKER_AMBRE')&&!!ap&&ap.input.includes('HISTORY_MARKER_AMBRE'),{direct_has_history:dp?.input.includes('HISTORY_MARKER_AMBRE'),agent_has_history:ap?.input.includes('HISTORY_MARKER_AMBRE'),agent_args:ap?.args});
 const memConv=(await api('/api/conversations',{title:'Memory scope A',projectId:fixtures.pA.id})).data;
 const memory=await journey('memory-cross-project',memConv.id,'direct','MEMORY_PROBE Recherche CROSSPROJECT_CANARY_ZEPHYR.');
 const mp=memory.providers.find(p=>p.event==='start');
 check('B03 regression: foreign project conversation excluded',!!mp&&!mp.input.includes('renseignement du projet B seulement'),{target_project:fixtures.pA.id,source_project:fixtures.pB.id,source_conversation:fixtures.foreign.id,prompt_has_foreign_body:mp?.input.includes('renseignement du projet B seulement'),streaming_row_absent:!mp?.input.includes('NONINDEXED_STREAMING_SENTINEL')});
 for(const mode of ['direct','group','debate','discussion','agentique']){
  const c=(await api('/api/conversations',{title:'Stop '+mode,mode})).data;
  const j=await journey('stop-'+mode,c.id,mode,'STOP_PROBE_'+mode+' Donne une réponse courte.',true);
  const stoppedAt=j.events.find(e=>e.type==='TEST.stop.sent')?.ms;
  const tail=j.events.filter(e=>e.ms>stoppedAt&&typeof e.delta==='string'&&e.delta.includes('LOCAL_FIXTURE_COMPLETE'));
  const completedProvider=j.providers.some(p=>p.event==='complete');
  check('B02 stop observation '+mode,typeof stoppedAt==='number'&&tail.length===0&&!completedProvider&&j.events.some(e=>e.type==='discussion.stopped'),{stopped_at_ms:stoppedAt,post_stop_final_chunks:tail.length,provider_completed_after_stop:completedProvider,stop_ack:j.events.some(e=>e.type==='discussion.stopped'),message_status:j.events.filter(e=>e.type==='message.done').map(e=>e.status)});
 }
 const concurrentConv=(await api('/api/conversations',{title:'One controller owner',mode:'direct'})).data;
 const concurrent=await journey('concurrent-turn',concurrentConv.id,'direct','STOP_PROBE_CONCURRENT',true);
 check('one active turn per conversation; duplicate cannot displace cancellation owner',concurrent.providers.filter(e=>e.event==='start').length===1&&concurrent.events.some(e=>e.type==='error'&&e.message.includes('encore actif')),{events:concurrent.events,provider_count:concurrent.providers.length});
 const projectMismatch=(await api('/api/conversations',{title:'Project target guard',mode:'projet',projectId:fixtures.pA.id})).data;
 const mismatch=await journey('project-target-mismatch',projectMismatch.id,'projet','Projet cible de test',false,{expectedProjectId:fixtures.pB.id});
 check('project mismatch refuses before provider',mismatch.providers.length===0&&mismatch.events.some(e=>e.type==='error'&&e.message.includes('Cible Projet')),{events:mismatch.events});
 results.finished_at=new Date().toISOString();
}catch(e){results.fatal={message:e.message,stack:e.stack};console.error(e);process.exitCode=1;}
finally{writeFileSync(new URL('http-results.json',OUT),JSON.stringify(results,null,2));if(app)await app.close();}
process.exit(process.exitCode??(results.checks.every(x=>x.ok)?0:1));
