import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const OUT=new URL('file://'+process.env.BOBY_PROOF_ROOT+'/');
const results={started_at:new Date().toISOString(),errors:[],requests:[],checks:[]};
const {app}=await (await import('../../src/server/app.ts')).buildApp({port:31171,labIsolated:true,staticRoot:process.env.BOBY_WEB_DIST_DIR});
let browser;
try{
 await app.listen({host:'127.0.0.1',port:31171});
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:1000},recordHar:{path:fileURLToPath(new URL('ui.har',OUT)),content:'omit'}});
 await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.hostname==='127.0.0.1'||u.protocol==='data:')return route.continue();results.requests.push({blocked_external:u.origin});return route.abort();});
 const page=await context.newPage();page.on('pageerror',e=>results.errors.push(e.message));
 await page.goto('http://127.0.0.1:31171/');
 await page.locator('#login-cl-token').fill('local-autopsy-fixture-token-2026-10-11');
 await page.getByRole('button',{name:'Se connecter',exact:true}).click();
 await page.waitForSelector('textarea',{timeout:15000});
 results.checks.push({name:'UI login and chat render from built artifact',ok:true});
 await page.getByRole('button',{name:/@Claude/}).waitFor({timeout:20000});
 const chips=page.locator('.participants button[aria-pressed]');
 for(let i=0;i<await chips.count();i++){
  const c=chips.nth(i); const want=(await c.innerText()).includes('@Claude');
  const selected=(await c.getAttribute('aria-pressed'))==='true';
  if(want!==selected&&await c.isEnabled())await c.click();
 }
 await page.getByRole('button',{name:'Nouvelle conversation',exact:true}).click();
 await page.locator('button.bclaude__card').filter({hasText:'Les IA sélectionnées répondent'}).click();
 await page.getByRole('textbox',{name:'Message au conseil'}).fill('STOP_PROBE_UI_DIRECT Une courte réponse de fixture.');
 await page.getByRole('button',{name:'Envoyer',exact:true}).click();
 await page.getByText('LOCAL_FIXTURE_STARTED',{exact:false}).first().waitFor();
 const stopDirect=await page.getByRole('button',{name:'Stop',exact:true}).count();
 await page.screenshot({path:fileURLToPath(new URL('ui-direct-streaming.png',OUT)),fullPage:true,animations:'disabled'});
 assert.equal(stopDirect,1);
 await page.getByRole('button',{name:'Stop',exact:true}).click();
 await page.getByRole('button',{name:'Envoyer',exact:true}).waitFor();
 results.checks.push({name:'UI direct Stop cancels the real CLI fixture',ok:!(await page.locator('body').innerText()).includes('LOCAL_FIXTURE_COMPLETE'),stop_button_count:stopDirect});
 await page.reload();await page.getByText('LOCAL_FIXTURE_STARTED',{exact:false}).first().waitFor();
 results.checks.push({name:'UI response survives browser reload from SQLite',ok:true});
 await page.getByRole('button',{name:'Nouvelle conversation',exact:true}).click();
 await page.locator('button.bclaude__card').filter({hasText:'Les IA dialoguent entre elles'}).click();
 await page.getByRole('textbox',{name:'Message au conseil'}).fill('STOP_PROBE_UI_DISCUSSION Une courte réponse de fixture.');
 await page.getByRole('button',{name:'Envoyer',exact:true}).click();
 await page.getByText('LOCAL_FIXTURE_STARTED',{exact:false}).first().waitFor();
 await page.getByRole('button',{name:'Stop',exact:true}).click();
 await page.getByRole('button',{name:'Envoyer',exact:true}).waitFor();
 await page.screenshot({path:fileURLToPath(new URL('ui-discussion-stopped.png',OUT)),fullPage:true,animations:'disabled'});
 results.checks.push({name:'UI discussion Stop returns composer and omits final tail',ok:!(await page.locator('body').innerText()).includes('LOCAL_FIXTURE_COMPLETE')});
 results.buttons=await page.getByRole('button').allTextContents();
 results.textareas=await page.locator('textarea').evaluateAll(ns=>ns.map(n=>({placeholder:n.getAttribute('placeholder'),label:n.getAttribute('aria-label')})));
 results.text=await page.locator('body').innerText();
 await page.screenshot({path:fileURLToPath(new URL('ui-login.png',OUT)),fullPage:true,animations:'disabled'});
 await context.close();
}catch(e){results.fatal={message:e.message,stack:e.stack};console.error(e);process.exitCode=1;}
finally{if(browser)await browser.close();await app.close();results.finished_at=new Date().toISOString();writeFileSync(new URL('ui-results.json',OUT),JSON.stringify(results,null,2));}
process.exit(process.exitCode??(results.checks.every(c=>c.ok)?0:1));
