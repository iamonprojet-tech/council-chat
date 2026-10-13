import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDriverIdentity} from './identity.ts';
import {SimulationToolDriver,resolvePersistedDriver} from './driver.ts';
test('invalid/legacy driver identities fail closed',()=>{
 for(const raw of [null,'','{','null','{}','{"version":2,"model":"x"}','{"version":1,"provider":"cli","model":"x"}','{"version":1,"provider":"openrouter","model":"x","endpoint":"file:///tmp/key"}']) assert.equal(parseDriverIdentity(raw),null);
 assert.equal(resolvePersistedDriver(null),null);
});
test('resume pins model/provider and refuses an executable no longer authorized',()=>{
 process.env.BOBY_AGENTIC_DRIVER='openrouter';process.env.CLAUDE_CLI_MODEL='changed';process.env.CLAUDE_CLI='/usr/bin/false';
 const identity={version:1,provider:'cli',model:'fixture-original',executable:'/fixture/original'} as const;
 assert.equal(resolvePersistedDriver(parseDriverIdentity(JSON.stringify(identity))),null);
 process.env.CLAUDE_CLI='/fixture/original';
 const driver=resolvePersistedDriver(parseDriverIdentity(JSON.stringify(identity)));
 assert.equal(driver?.model,'fixture-original');assert.deepEqual(driver?.identity,identity);
 delete process.env.OPENROUTER_API_KEY;
 assert.equal(resolvePersistedDriver({version:1,provider:'openrouter',model:'fixture',endpoint:'https://fixture.invalid'}),null);
});
test('simulation requires no provider and returns explicit inert result',async()=>{
 const driver=new SimulationToolDriver();const result=await driver.complete();assert.equal(driver.model,'simulation:local');assert.deepEqual(result.tool_calls,[]);assert.match(result.content,/Simulation locale/);
 assert.equal(resolvePersistedDriver(driver.identity)?.model,driver.model);
});

test('reprise OpenRouter conserve exactement le fournisseur, le modèle et son endpoint sans appel réseau',()=>{
 const previous=process.env.OPENROUTER_API_KEY;
 try{
  process.env.OPENROUTER_API_KEY='fixture-local-no-provider-call';
  const identity={version:1,provider:'openrouter',model:'historical-model',endpoint:'https://openrouter.ai/api/v1'} as const;
  const driver=resolvePersistedDriver(identity);
  assert.deepEqual(driver?.identity,identity);assert.equal(driver?.model,identity.model);
 }finally{if(previous===undefined)delete process.env.OPENROUTER_API_KEY;else process.env.OPENROUTER_API_KEY=previous;}
});


test('review26: plaintext, malformed and credential-bearing persisted endpoints are refused',()=>{
 for(const endpoint of ['http://example.invalid/api/v1','https://','https://user:pass@example.invalid/api/v1','https://example.invalid/#fragment']){
  assert.equal(parseDriverIdentity(JSON.stringify({version:1,provider:'openrouter',model:'fixture',endpoint})),null,endpoint);
 }
});
test('review26: persisted executable and endpoint cannot override current server authorization',()=>{
 const cli=process.env.CLAUDE_CLI,key=process.env.OPENROUTER_API_KEY;
 try{
  process.env.CLAUDE_CLI='/approved/claude';process.env.OPENROUTER_API_KEY='fixture-not-sent';
  assert.equal(resolvePersistedDriver({version:1,provider:'cli',model:'fixture',executable:'/unapproved/program'}),null);
  assert.equal(resolvePersistedDriver({version:1,provider:'openrouter',model:'fixture',endpoint:'https://unapproved.invalid/api/v1'}),null);
  assert.equal(resolvePersistedDriver({version:1,provider:'openrouter',model:'fixture',endpoint:'http://openrouter.ai/api/v1'}),null);
 }finally{if(cli===undefined)delete process.env.CLAUDE_CLI;else process.env.CLAUDE_CLI=cli;if(key===undefined)delete process.env.OPENROUTER_API_KEY;else process.env.OPENROUTER_API_KEY=key;}
});


test('canonical persisted OpenRouter identity without a configured key refuses resume',()=>{
 const previous=process.env.OPENROUTER_API_KEY;
 try{
  delete process.env.OPENROUTER_API_KEY;
  assert.equal(resolvePersistedDriver({version:1,provider:'openrouter',model:'historical-model',endpoint:'https://openrouter.ai/api/v1'}),null);
 }finally{if(previous===undefined)delete process.env.OPENROUTER_API_KEY;else process.env.OPENROUTER_API_KEY=previous;}
});
