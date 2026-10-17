import assert from 'node:assert/strict';
import {after,before,it} from 'node:test';
import {startHarness} from './harness.mjs';
let harness;
before(async()=>{harness=await startHarness({port:8930});},{timeout:120_000});
after(async()=>{await harness?.close();});
it('clean editor logout clears authentication without an unsaved-changes dialog',async()=>{
 const {ctx,page}=await harness.newPage();
 try{
  await page.getByRole('button',{name:'Réglages',exact:true}).click();
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/auth/logout'));
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Compte", exact: true }).click();
      await page.getByRole('button',{name:'Se déconnecter',exact:true}).click();
  assert.equal((await response).status(),200);
  assert.equal(await page.getByRole('dialog',{name:'Quitter avec une saisie non enregistrée ?',exact:true}).count(),0);
  assert.equal((await page.request.get(harness.baseUrl+'/api/projects')).status(),401);
  assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),false);
 }finally{await ctx.close();}
});
