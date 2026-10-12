import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
const out=process.env.BOBY_PROOF_ROOT;
const gates=[['precommit','pre-commit',['run','--all-files']],['semgrep','semgrep',['--config','p/security-audit','--error','src/server/agentic','src/server/editor','src/server/memory_v2','src/server/media']],['security','make',['security-min']],['release-tests','make',['test','BASE_REF=a67cda4a3031702b27658c70c90b1208926da7c8','TARGET_REF=INDEX']],['cross-review','./scripts/cross-review.sh',['--base','a67cda4a3031702b27658c70c90b1208926da7c8']]];
const results=[];
for(const [name,bin,args] of gates){const r=spawnSync(bin,args,{env:process.env,encoding:'utf8',timeout:180000,maxBuffer:10*1024*1024});writeFileSync(out+'/'+name+'.log',(r.stdout??'')+(r.stderr??''));results.push({name,exit:r.status,error:r.error?.message??null,signal:r.signal,log:name+'.log'});}
writeFileSync(out+'/release-gates.json',JSON.stringify(results,null,2));
process.exitCode=results.some(r=>r.exit!==0||r.error!==null||r.signal!==null)?1:0;
