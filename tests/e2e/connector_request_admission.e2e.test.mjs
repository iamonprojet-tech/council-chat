import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { startHarness } from './harness.mjs';

let harness;
before(async()=>{harness=await startHarness({port:8927});},{timeout:180000});
after(async()=>{await harness?.close();});

const connector=(ready,failed=false)=>({id:'codex',displayName:'Codex',tier:1,kind:'cli',enabled:true,experimental:false,requiresManualLogin:false,supportsGroupDebate:true,supportsStreaming:true,request_ready:ready,health:{ok:!ready&&!failed,available:true,authenticated:true,inference_tested:!ready&&!failed,failed,detail:'Fixture locale'}});

for(const [name,info,canSend]of [
 ['preuve expirée et demande possible',connector(true),true],
 ['admission refusée malgré une ancienne preuve',connector(false),false],
 ['échec connu malgré un drapeau prêt',connector(true,true),false],
])test(name,async()=>{
 const commands=[];let healthProbes=0;
 const stamp=new Date().toISOString();
 const conversation={id:'admission-ui',title:'Conversation de test',mode:'direct',context_path:null,project_id:null,created_at:stamp,updated_at:stamp};
 const {ctx,page}=await harness.newPage({beforeGoto:async(page)=>{
  await page.routeWebSocket('**/ws',ws=>ws.onMessage(m=>commands.push(JSON.parse(String(m)))));
  await page.route('**/api/connectors',r=>r.fulfill({json:{connectors:[info],tier2Enabled:false}}));
  await page.route(/\/api\/connectors\/(test|codex\/health)$/,r=>{healthProbes++;return r.fulfill({status:500,json:{error:'Aucune sonde attendue'}});});
  await page.route('**/api/conversations?scope=archived',r=>r.fulfill({json:{conversations:[]}}));
  await page.route('**/api/conversations',r=>r.request().method()==='POST'?r.fulfill({json:conversation}):r.fulfill({json:{conversations:[conversation]}}));
  await page.route('**/api/conversations/admission-ui',r=>r.fulfill({json:{conversation,messages:[]}}));
 }});
 try{
  await page.getByRole('button',{name:/^Nouvelle demande/}).first().click();
  const input=page.locator('.bclaude__dock textarea');
  await input.waitFor();
  // Sélecteur d'IA : une IA admise est sous « disponibles », sinon sous « à connecter » (non choisissable).
  await page.getByRole('button',{name:/boby choisit|Codex|Boby s'en occupe/}).first().click();
  const option=page.getByRole('option',{name:/Codex/});
  await option.waitFor();
  assert.equal(await option.getAttribute('aria-disabled')==='true',!canSend);
  await page.keyboard.press('Escape');
  await input.fill('Une demande explicite');
  const send=page.getByRole('button',{name:'Envoyer',exact:true});
  assert.equal(await send.isDisabled(),!canSend);
  if(canSend){
   await send.click();
   for(let i=0;i<50&&!commands.some(c=>c.type==='send');i++)await page.waitForTimeout(100);
   const sent=commands.filter(c=>c.type==='send');
   assert.equal(sent.length,1);
   assert.deepEqual(sent[0].participantIds,['codex']);
   assert.equal(sent[0].text,'Une demande explicite');
  }else assert.equal(commands.filter(c=>c.type==='send').length,0);
  assert.equal(healthProbes,0);
 }finally{await ctx.close();}
});
