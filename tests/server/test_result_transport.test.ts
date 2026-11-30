import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, openSync, closeSync, rmSync } from "node:fs";
import { tmpdir, devNull } from "node:os";
import { join } from "node:path";
import { preserveTestResults } from "../../scripts/test-result-transport.mjs";

const preload = new URL("../../scripts/test-result-transport.mjs", import.meta.url).href;
const reporter = new URL("../../scripts/test-tap-reporter.mjs", import.meta.url).href;

test("non-test processes leave stdout untouched and missing test transports fail closed", () => {
  const untouched = { get _handle() { throw new Error("unexpected access"); } };
  preserveTestResults(undefined, untouched);
  preserveTestResults("custom-context", untouched);
  assert.throws(() => preserveTestResults("child-v8", {}), /cannot be made blocking/);
  assert.throws(() => preserveTestResults("child-v8", { _handle: {} }), /cannot be made blocking/);
  assert.throws(() => preserveTestResults("child-v8", { _handle: { setBlocking() { throw new Error("transport refused"); } } }), /transport refused/);
});

test("concurrent forced children preserve every result, including the final failure and leaked handles", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-result-transport-"));
  try {
    const files = Array.from({ length: 4 }, (_, file) => {
      const path = join(dir, `stress-${file}.test.mjs`);
      writeFileSync(path, `import {test} from 'node:test';
` +
        `if(process.env.TRANSPORT_LEAK==='1')setInterval(()=>{},1000);
` +
        `for(let i=0;i<500;i++)test('file-${file}-case-'+i,()=>{` +
        `if(process.env.TRANSPORT_FAIL==='1'&&${file}===3&&i===499)throw new Error('intentional-last-failure');});
`);
      return path;
    });
    for (const [forced, fail, leak] of [[false, false, false], [true, false, false], [true, true, false], [true, false, true]]) {
      // Hors TTY, Node ≥ 23 imprime « spec » par défaut : le résumé `# tests N` exige TAP explicite.
      const env = { ...process.env, TRANSPORT_FAIL: fail ? "1" : "0", TRANSPORT_LEAK: leak ? "1" : "0" };
      delete env.NODE_TEST_CONTEXT;
      const run = spawnSync(process.execPath, ["--test", "--test-concurrency=4", "--test-timeout=15000",
        ...(forced ? ["--test-force-exit", `--import=${preload}`, `--test-reporter=${reporter}`] : ["--test-reporter=tap"]), ...files],
      { cwd: dir, env, encoding: "utf8", timeout: 20000, maxBuffer: 4000000 });
      assert.equal(run.error, undefined, run.stderr);
      assert.equal(run.status, fail ? 1 : 0, run.stderr);
      assert.match(run.stdout, /^# tests 2000$/m, JSON.stringify({forced,fail,leak,tail:run.stdout.slice(-500)}));
      assert.match(run.stdout, new RegExp(`^# pass ${fail ? 1999 : 2000}$`, "m"));
      assert.match(run.stdout, new RegExp(`^# fail ${fail ? 1 : 0}$`, "m"));
      if (fail) assert.match(run.stdout, /intentional-last-failure/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('regular-file stdout is already synchronous and still reports every forced result',()=>{
 const root=mkdtempSync(join(tmpdir(),'boby-transport-file-')),out=join(root,'tap.log'),fd=openSync(out,'w');
 try{
  preserveTestResults('runner',{fd});
  const file=join(root,'fixture.test.mjs');writeFileSync(file,"import{test}from'node:test';setInterval(()=>{},1000);for(let i=0;i<50;i++)test('file-'+i,()=>{});");
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  const run=spawnSync(process.execPath,['--test','--test-force-exit',`--import=${preload}`,`--test-reporter=${reporter}`,file],{cwd:root,env,stdio:['ignore',fd,'pipe'],encoding:'utf8',timeout:10000});
  assert.equal(run.status,0,run.stderr);assert.match(readFileSync(out,'utf8'),/^# tests 50$/m);
 }finally{closeSync(fd);rmSync(root,{recursive:true,force:true});}
});

test('the CLI parent really enables blocking output and preserves a final failure with a slow consumer',async()=>{
 const root=mkdtempSync(join(tmpdir(),'boby-transport-parent-')),observed=join(root,'parent.json'),wrapper=join(root,'observed-reporter.mjs');
 writeFileSync(wrapper,`import realReporter from ${JSON.stringify(reporter)};import{writeFileSync}from'node:fs';const handle=process.stdout._handle;const set=handle.setBlocking;handle.setBlocking=function(value){if(value)writeFileSync(${JSON.stringify(observed)},JSON.stringify({pid:process.pid,blocking:value}));return set.call(this,value)};export default realReporter;`);
 const files=Array.from({length:2},(_,f)=>{const file=join(root,f+'.test.mjs');writeFileSync(file,`import{test}from'node:test';setInterval(()=>{},1000);for(let i=0;i<1000;i++)test('parent-${f}-'+i,()=>{if(${f}===1&&i===999)throw Error('retained-final-failure')});`);return file;});
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const child=spawn(process.execPath,['--test','--test-force-exit','--test-concurrency=2',`--import=${preload}`,'--test-reporter='+wrapper,...files],{cwd:root,env,stdio:['ignore','pipe','pipe'],detached:true});
 let stdout='',stderr='';child.stdout!.pause();child.stdout!.on('data',d=>{stdout+=d});child.stderr!.on('data',d=>{stderr+=d});
 const resume=setTimeout(()=>child.stdout!.resume(),1500);
 const deadline=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}},20000);
 try{
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
  assert.equal(code,1,stderr);assert.deepEqual(JSON.parse(readFileSync(observed,'utf8')),{pid:child.pid,blocking:true});
  assert.match(stdout,/^# tests 2000$/m);assert.match(stdout,/^# pass 1999$/m);assert.match(stdout,/^# fail 1$/m);assert.match(stdout,/retained-final-failure/);
 }finally{clearTimeout(resume);clearTimeout(deadline);rmSync(root,{recursive:true,force:true});}
});


test("synchronous null-device stdout preserves successful and failing test exit status",()=>{
 const root=mkdtempSync(join(tmpdir(),"boby-transport-null-")),fd=openSync(devNull,"w");
 try{
  preserveTestResults("runner",{fd});
  const file=join(root,"fixture.test.mjs");writeFileSync(file,"import{test}from'node:test';test('intentional',()=>{if(process.env.FIXTURE_FAIL==='1')throw Error('intentional-fixture-failure')});");
  for(const fail of [false,true]){
   const env={...process.env,FIXTURE_FAIL:fail?"1":"0"};delete env.NODE_TEST_CONTEXT;
   const run=spawnSync(process.execPath,["--test","--test-force-exit",`--import=${preload}`,`--test-reporter=${reporter}`,file],{cwd:root,env,stdio:["ignore",fd,"pipe"],encoding:"utf8",timeout:10000});
   assert.equal(run.error,undefined,run.stderr);assert.equal(run.status,fail?1:0,run.stderr);
  }
 }finally{closeSync(fd);rmSync(root,{recursive:true,force:true});}
});
