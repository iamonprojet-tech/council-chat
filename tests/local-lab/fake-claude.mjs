#!/opt/homebrew/bin/node
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const proofRoot = process.env.BOBY_PROOF_ROOT ?? readFileSync(new URL('active-proof-root.txt', import.meta.url), 'utf8').trim();
const logFile = fileURLToPath(new URL('file://' + proofRoot + '/provider.jsonl'));
const record = (x) => appendFileSync(logFile, JSON.stringify({at:new Date().toISOString(),pid:process.pid,...x})+'\n');
if (process.argv.includes('--version')) { console.log('fixture-claude 1.0'); process.exit(0); }
let input=''; for await (const chunk of process.stdin) input+=chunk;
record({event:'start',args:process.argv.slice(2),input});
const emit = (x) => process.stdout.write(JSON.stringify(x)+'\n');
const slow = input.includes('STOP_PROBE_');
const final = 'LOCAL_FIXTURE_COMPLETE';
if (input.includes('APPROVAL_PROBE') && !input.includes("[Résultat de l'outil")) {
 emit({type:'assistant',message:{content:[{type:'tool_use',id:'fixture-confirm-call',name:'mcp__boby__fixture__confirm',input:{args:{fixture:'no-external-effect'}}}]}});
 await new Promise(r=>setTimeout(r,500));process.exit(0);
}
if (slow) {
  emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'LOCAL_FIXTURE_STARTED '}}});
  await new Promise(r=>setTimeout(r,2200));
  emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:final}}});
}
record({event:'complete'});
emit({type:'result',is_error:false,result:final});
