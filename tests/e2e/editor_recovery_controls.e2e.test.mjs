import assert from 'node:assert/strict';
import {after,before,it} from 'node:test';
import {startHarness} from './harness.mjs';
import {goTo} from './nav.mjs';
let harness;
before(async()=>{harness=await startHarness({port:8931});},{timeout:120_000});
after(async()=>{await harness?.close();});
it('personal editor saves through its real isolated endpoint and clears dirty state',async()=>{
 const {ctx,page}=await harness.newPage({path:'/?ui=legacy',readySelector:'.cc-shell',beforeGoto:async p=>{
  const created=await p.request.post(harness.baseUrl+'/api/editor/file',{data:{path:'notes.ts',content:'export const note = 1;\n'}});
  assert.equal(created.status(),200);
 }});
 try{
  await page.getByRole("complementary", { name: "Navigation principale" }).getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole('heading',{level:1,name:'Éditeur boby',exact:true}).waitFor();
  await page.locator('.editor-panel__file').filter({hasText:'notes.ts'}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — notes.ts',exact:true});
  await input.fill('export const note = 2;\n');
  await page.getByRole('button',{name:'Sauver',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Sauvé : notes.ts'}).waitFor();
  assert.equal((await (await page.request.get(harness.baseUrl+'/api/editor/file?path=notes.ts')).json()).content,'export const note = 2;\n');
  assert.ok(await page.getByRole('button',{name:'Sauver',exact:true}).isDisabled());
  assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),false);
 }finally{await ctx.close();}
});
it('initial proposal-list failure is visible and a reload recovers the real list',async()=>{
 const pattern='**/api/projects/*/editor/proposals';let id;
 const {ctx,page}=await harness.newPage({beforeGoto:async p=>{
  const response=await p.request.post(harness.baseUrl+'/api/projects',{data:{name:'Proposal list recovery',slug:'proposal-list-recovery'}});
  assert.ok([200,201].includes(response.status()));id=(await response.json()).id;
  await p.addInitScript(projectId=>localStorage.setItem('boby.currentProjectId',projectId),id);
  // Only this failure is a fixture; reload below uses the real local API.
  await p.route(pattern,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Liste temporairement indisponible'})}));
 }});
 try{
  await goTo(page, "Studio");
  await page.getByRole('status').filter({hasText:'Liste temporairement indisponible'}).waitFor();
  await page.unroute(pattern);await page.reload();
  await goTo(page, "Studio");
  const region=page.getByRole('region',{name:'Propositions du projet'});await region.waitFor();
  const response=await page.request.get(harness.baseUrl+'/api/projects/'+id+'/editor/proposals');
  assert.equal(response.status(),200);assert.deepEqual((await response.json()).proposals,[]);
  assert.equal(await page.getByRole('status').filter({hasText:'Liste temporairement indisponible'}).count(),0);
 }finally{await ctx.close();}
});
