import assert from 'node:assert/strict';
import {afterEach, beforeEach, it} from 'node:test';
import {readFileSync, writeFileSync, mkdirSync, chmodSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {startHarness} from './harness.mjs';
import {goTo} from './nav.mjs';

let harness;
const uiBuildCache = {};
let previousDbPath, firstBuildHash;
beforeEach(async () => {
  harness = await startHarness({port:8926, uiBuildCache});
  assert.notEqual(harness.dbPath, previousDbPath);
  assert.equal(harness.uiBuild.reused, Boolean(previousDbPath));
  if (firstBuildHash) assert.equal(harness.uiBuild.sha256, firstBuildHash);
  firstBuildHash = harness.uiBuild.sha256;
  previousDbPath = harness.dbPath;
}, {timeout:120_000});
afterEach(async () => { await harness?.close(); });
function commit(repo, message) {
  const env = {PATH:'/usr/bin:/bin', GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null'};
  for (const args of [['add','one.ts','two.ts'],['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null','commit','-qm',message]]) {
    execFileSync('/usr/bin/git',args,{cwd:repo,env,stdio:'pipe'});
  }
}
async function projectPage(slug, onlyConversation = false) {
  let repo, project;
  const view = await harness.newPage({beforeGoto:async page => {
    const response=await page.request.post(harness.baseUrl+'/api/projects',{data:{name:'Studio '+slug,slug}});
    assert.ok([200,201].includes(response.status()));
    project=await response.json();
    repo=join(dirname(harness.dbPath),'projects',slug,'repo');
    assert.equal(project.repo_path,repo);
    writeFileSync(join(repo,'one.ts'),'export const one = 1;\n');
    writeFileSync(join(repo,'two.ts'),'export const two = 2;\n');
    commit(repo,'Initial project files');
    const conversation=await (await page.request.post(harness.baseUrl+'/api/conversations',{data:{title:'Studio integration',mode:'direct',projectId:project.id}})).json();
    const listResponse=await page.request.get(harness.baseUrl+'/api/conversations');
    const listed=await listResponse.json();
    assert.equal(listResponse.status(),200,JSON.stringify({endpoint:'/api/conversations',status:listResponse.status(),body:listed}));
    const fullConversation=listed.conversations.find(item=>item.id===conversation.id);
    assert.ok(fullConversation);
    if (onlyConversation) await page.route('**/api/conversations', async route => {
      if (route.request().method() === 'GET') await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({conversations:[fullConversation]})});
      else await route.continue();
    });
    await page.addInitScript(({projectId,conversationId}) => {
      localStorage.setItem('boby.currentProjectId',projectId);
      localStorage.setItem('boby.conversationId',conversationId);
    },{projectId:project.id,conversationId:conversation.id});
  }});
  await openStudio(view.page);
  return {...view,repo,project};
}
async function openStudio(page) {
  const studio=page.getByRole('heading',{name:'Studio de mission',exact:true});
  if(!(await studio.isVisible()))await goTo(page, "Studio");
  await page.getByRole('heading',{name:'Studio de mission',exact:true}).waitFor();
}
async function edit(page, path, content) {
  await page.locator('.editor-panel__file').filter({hasText:path}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — '+path,exact:true});
  await input.fill(content);
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Brouillon enregistré : '+path}).waitFor();
  return input;
}
it('fixtures Studio : le quota réel reste actif et le cas suivant reçoit une session indépendante',async()=>{
 const {ctx,page}=await harness.newPage();
 try{
  let refused;
  for(let attempt=0;attempt<241;attempt++){
   // Les lectures d'une session ont un seau à part (6000/min) : le quota de 240 se mesure sur des écritures.
   const response=await page.request.post(harness.baseUrl+'/api/auth/sessions/revoke',{data:{idPrefix:'zzzzzzzzzzzz'}});
   const body=await response.json();
   if(response.status()===429){refused=body;break;}
   assert.notEqual(response.status(),401);
  }
  assert.deepEqual(refused,{error:'Trop de requêtes'});
 }finally{await ctx.close();}
});
it('projet réel : deux brouillons, revue, refus et redémarrage sans écriture du dépôt', async () => {
  const {ctx,page,repo,project}=await projectPage('studio-drafts');
  try {
    await edit(page,'one.ts','export const one = 10;\n');
    await edit(page,'two.ts','export const two = 20;\n');
    await page.getByRole('button',{name:'Préparer la revue',exact:true}).click();
    const review=page.getByRole('region',{name:'Propositions du projet'});
    await review.getByRole('button',{name:'Refuser cette proposition',exact:true}).waitFor();
    const text=await review.innerText();
    assert.ok(text.includes('one.ts')&&text.includes('two.ts')&&text.includes('tests non exécutés'));
    await page.setViewportSize({width:390,height:844});
    await review.locator('pre').scrollIntoViewIfNeeded();
    assert.ok(await review.locator('pre').isVisible());
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const mobileBounds=await review.boundingBox();assert.ok(mobileBounds && mobileBounds.x>=0&&mobileBounds.x+mobileBounds.width<=390,'review must fit the mobile viewport');
    await review.getByRole('button',{name:'Refuser cette proposition',exact:true}).click();
    await review.getByRole('button',{name:/refusée/}).waitFor();
    await harness.restartServer();
    await page.reload();
    await page.setViewportSize({width:1600,height:1100});
    await openStudio(page);
    await page.getByRole('region',{name:'Propositions du projet'}).getByRole('button',{name:/refusée/}).waitFor();
    const {proposals}=await (await page.request.get(harness.baseUrl+'/api/projects/'+project.id+'/editor/proposals')).json();
    assert.equal(proposals[0].status,'rejected');
    const apply=await page.request.post(harness.baseUrl+'/api/patches/'+proposals[0].id+'/apply',{data:{}});
    assert.ok(apply.status()>=400);
    assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
    assert.equal(readFileSync(join(repo,'two.ts'),'utf8'),'export const two = 2;\n');
  } finally { await ctx.close(); }
});
it('projet réel : conflit humain visible, résolution persistée dans le seul brouillon', async () => {
  const {ctx,page,repo}=await projectPage('studio-conflict');
  try {
    const input=await edit(page,'one.ts','export const one = 10;\n');
    writeFileSync(join(repo,'one.ts'),'export const one = 100; // human\n');
    commit(repo,'Human change');
    await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
    const conflict=page.getByRole('region',{name:'Résolution du conflit'});
    await conflict.waitFor();
    assert.equal(await input.inputValue(),'export const one = 10;\n');
    assert.match(await conflict.innerText(),/export const one = 100/);
    assert.ok(await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).isDisabled());
    assert.ok(await page.getByRole('button',{name:'Préparer la revue',exact:true}).isDisabled());
    let savesWhileConflicted = 0;
    const observe = request => {if(request.method()==='POST'&&request.url().endsWith('/editor/file'))savesWhileConflicted++;};
    page.on('request', observe);
    await input.press('Control+s');
    await input.press('Meta+s');
    await input.fill('export const one = 101; // resolved\n');
    await input.press('Control+s');
    await input.press('Meta+s');
    assert.equal(savesWhileConflicted,0);
    page.off('request',observe);
    await page.getByRole('button',{name:'Conserver cette résolution',exact:true}).click();
    await page.getByRole('status').filter({hasText:'Résolution conservée dans le brouillon : one.ts'}).waitFor();
    await page.reload();await openStudio(page);
    await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
    assert.equal(await input.inputValue(),'export const one = 101; // resolved\n');
    assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 100; // human\n');
  } finally { await ctx.close(); }
});

it('projet réel : erreurs de revue et de refus visibles, brouillon conservé puis reprise',async()=>{
 const {ctx,page,repo}=await projectPage('studio-errors');
 try {
  const input=await edit(page,'one.ts','export const one = 30;\n');
  const proposalPattern='**/api/projects/*/editor/proposals';
  await page.route(proposalPattern,async route=>{
   if(route.request().method()==='POST')await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture revue indisponible'})});
   else await route.continue();
  });
  await page.getByRole('button',{name:'Préparer la revue',exact:true}).click();
  await page.getByRole('status').filter({hasText:'fixture revue indisponible'}).waitFor();
  assert.equal(await input.inputValue(),'export const one = 30;\n');
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
  await page.unroute(proposalPattern);
  await page.getByRole('button',{name:'Préparer la revue',exact:true}).click();
  const review=page.getByRole('region',{name:'Propositions du projet'});
  const reject=review.getByRole('button',{name:'Refuser cette proposition',exact:true});await reject.waitFor();
  const title=review.getByRole('button',{name:/à relire/});await title.click();
  assert.equal(await reject.count(),0);await title.click();await reject.waitFor();
  await page.route('**/api/patches/*/reject',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture refus indisponible'})}));
  await reject.click();await page.getByRole('status').filter({hasText:'fixture refus indisponible'}).waitFor();
  assert.ok(await reject.isVisible());
  await page.unroute('**/api/patches/*/reject');await reject.click();
  await review.getByRole('button',{name:/refusée/}).waitFor();
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 }finally{await ctx.close();}
});


it('raccourcis Studio : sauvegarde unique, saisie gelée pendant envoi et aucun fichier du dépôt modifié',async()=>{
 const {ctx,page,repo}=await projectPage('studio-shortcut');
 let release;
 try {
  const empty=page.getByRole('textbox',{name:'Éditeur de code — aucun fichier ouvert',exact:true});
  await empty.press('Control+s');
  await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true});
  await input.fill('export const one = 40;\n');
  let requests=0, entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const blocked=new Promise(resolve=>{release=resolve;});
  const pattern='**/api/projects/*/editor/file';
  await page.route(pattern,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   requests++;entered();await blocked;await route.continue();
  });
  await input.press('Control+s');await started;
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).waitFor();
  await input.press('Meta+s');
  await input.fill('MUST_NOT_REPLACE_IN_FLIGHT_DRAFT');
  assert.equal(await input.inputValue(),'export const one = 40;\n');
  assert.equal(requests,1);
  release();
  await page.getByRole('status').filter({hasText:'Brouillon enregistré : one.ts'}).waitFor();
  await page.unroute(pattern);
  await input.fill('export const one = 41;\n');
  const saved=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/editor/file'));
  await input.press('Meta+s');assert.equal((await saved).status(),200);
  await page.goto(harness.baseUrl+'/?ui=legacy',{waitUntil:'networkidle'});
  await page.locator('.cc-shell').waitFor();
  await page.getByRole("complementary", { name: "Navigation principale" }).getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole('heading',{level:1,name:'Éditeur boby',exact:true}).waitFor();
  await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  assert.equal(await page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true}).inputValue(),'export const one = 41;\n');
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 } finally {release?.();await ctx.close();}
});

it('Studio sans conversation active et états de vérification explicites',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-no-conversation',true);
 page.setDefaultTimeout(15000);
 try {
  await goTo(page, "Discussions");
  await page.getByRole('button',{name:'Actions sur « Studio integration »',exact:true}).click();
  await page.getByRole('menuitem',{name:'Archiver',exact:true}).click();
  await page.getByRole('group',{name:"Confirmer l'archivage de Studio integration",exact:true}).getByRole('button',{name:'Confirmer',exact:true}).click();
  await page.getByText("Conversation archivée (rien n'a été supprimé).",{exact:true}).waitFor();
  await openStudio(page);
  await edit(page,'one.ts','export const one = 50;\n');
  const request=page.waitForRequest(request=>request.method()==='POST'&&request.url().endsWith('/editor/proposals'));
  await page.getByRole('button',{name:'Préparer la revue',exact:true}).click();
  assert.equal((await request).postDataJSON().conversation_id,null);
  const review=page.getByRole('region',{name:'Propositions du projet'});
  await review.getByRole('button',{name:'Refuser cette proposition',exact:true}).waitFor();
  const endpoint=harness.baseUrl+'/api/projects/'+project.id+'/editor/proposals';
  const response=await page.request.get(endpoint), stored=await response.json();
  assert.equal(stored.proposals[0].conversation_id,null);
  // Réponse synthétique signalée : exercer l'affichage d'un état nouveau,
  // sans attribuer de tests réussis à la vraie proposition enregistrée.
  stored.proposals[0].status='blocked';stored.proposals[0].verification='failed';
  await page.route('**/api/projects/*/editor/proposals',route=>route.request().method()==='GET'
    ?route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(stored)}):route.continue());
  await page.reload();await openStudio(page);
  const refreshed=page.getByRole('region',{name:'Propositions du projet'});
  await refreshed.getByRole('button',{name:/blocked/}).click();
  await refreshed.getByText('Vérification : failed',{exact:true}).waitFor();
  assert.equal(await refreshed.getByRole('button',{name:'Refuser cette proposition',exact:true}).count(),0);
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 } catch(error) {
  if(process.env.BOBY_BROWSER_DIAGNOSTIC_DIR) {await page.screenshot({path:process.env.BOBY_BROWSER_DIAGNOSTIC_DIR+'/studio-no-conversation.png',fullPage:true});writeFileSync(process.env.BOBY_BROWSER_DIAGNOSTIC_DIR+'/studio-no-conversation.txt',await page.locator('body').innerText());}
  throw error;
 } finally {await ctx.close();}
});

it('brouillon orphelin : récupération visible après suppression et redémarrage, puis restauration',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-orphan');
 const original='export const one = 1;\n',saved='export const one = 42; // saved work\n';
 try {
  await edit(page,'one.ts',saved);
  const {unlinkSync,existsSync}=await import('node:fs');unlinkSync(join(repo,'one.ts'));
  await harness.restartServer();await page.reload();await openStudio(page);
  const drafts=page.getByRole('region',{name:'Brouillons conservés'});
  await drafts.getByRole('button',{name:'one.ts',exact:true}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true});
  assert.equal(await input.inputValue(),saved);assert.equal(await input.getAttribute('readonly'),'');
  await page.getByRole('heading',{name:'Le fichier source est indisponible',exact:true}).waitFor();
  for(const name of ['Enregistrer le brouillon','Préparer la revue','Conserver cette résolution'])assert.ok(await page.getByRole('button',{name,exact:true}).isDisabled());
  let saves=0;const observe=r=>{if(r.request().method()==='POST'&&r.url().includes('/editor/'))saves++;};page.on('response',observe);
  await input.press('Control+s');await input.press('Meta+s');await input.press('Tab');
  assert.equal(await input.inputValue(),saved);
  await page.setViewportSize({width:390,height:844});await input.scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(saves,0);page.off('response',observe);
  assert.equal(existsSync(join(repo,'one.ts')),false);
  assert.equal((await (await page.request.get(harness.baseUrl+'/api/projects/'+project.id+'/editor/proposals')).json()).proposals.length,0);
  writeFileSync(join(repo,'one.ts'),original);
  await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Ouvert : one.ts'}).waitFor();
  assert.equal(await input.inputValue(),saved);assert.equal(await input.getAttribute('readonly'),null);
  await input.fill('export const one = 43; // recovered\n');
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Brouillon enregistré : one.ts'}).waitFor();
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),original);
 }finally{await ctx.close();}
});

it('brouillons : raccourci sans modification, suppression confirmée et version concurrente protégée',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-discard');
 const endpoint=harness.baseUrl+'/api/projects/'+project.id+'/editor';
 try {
  await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true});
  await input.press('Control+s');await input.press('Meta+s');
  assert.deepEqual((await (await page.request.get(endpoint+'/tree')).json()).draft_paths,[]);
  await input.fill('export const one = 71;\n');
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Brouillon enregistré : one.ts'}).waitFor();
  const discard=page.getByRole('button',{name:'Supprimer ce brouillon',exact:true});
  await input.fill('unsaved local');assert.ok(await discard.isDisabled());
  await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
  await page.getByRole('dialog',{name:'Abandonner les modifications ?'}).getByRole('button',{name:'Abandonner et ouvrir',exact:true}).click();
  await discard.click();
  let dialog=page.getByRole('dialog',{name:'Supprimer ce brouillon ?'});
  await dialog.getByRole('button',{name:'Annuler',exact:true}).click();
  assert.equal(await input.inputValue(),'export const one = 71;\n');
  const pattern='**/api/projects/*/editor/file/discard';
  for (const failure of [
   {contentType:'application/json',body:JSON.stringify({error:'suppression fixture indisponible'}),expected:'suppression fixture indisponible'},
   {contentType:'application/json',body:'{}',expected:'HTTP 503'},
   {contentType:'text/html',body:'<p>upstream unavailable</p>',expected:'HTTP 503'},
  ]) {
   await page.route(pattern,route=>route.fulfill({status:503,contentType:failure.contentType,body:failure.body}));
   await discard.click();await dialog.getByRole('button',{name:'Supprimer le brouillon',exact:true}).click();
   await page.getByRole('status').filter({hasText:failure.expected}).waitFor();
   assert.equal(await input.inputValue(),'export const one = 71;\n');
   assert.equal((await (await page.request.get(endpoint+'/file?path=one.ts')).json()).content,'export const one = 71;\n');
   await page.unroute(pattern);
  }
  await discard.click();
  const stored=await (await page.request.get(endpoint+'/file?path=one.ts')).json();
  assert.equal((await page.request.post(endpoint+'/file',{data:{...stored,content:'export const one = 72; // other tab\n'}})).status(),200);
  await dialog.getByRole('button',{name:'Supprimer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Ce brouillon a changé'}).waitFor();
  assert.match((await (await page.request.get(endpoint+'/file?path=one.ts')).json()).content,/other tab/);
  await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Éditeur de code — one.ts"]')?.value.includes('other tab'));
  await discard.click();await dialog.getByRole('button',{name:'Supprimer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Brouillon supprimé.'}).waitFor();
  assert.deepEqual((await (await page.request.get(endpoint+'/tree')).json()).draft_paths,[]);
  assert.equal((await (await page.request.get(endpoint+'/file?path=one.ts')).json()).draft_version,0);
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 }finally{await ctx.close();}
});

it('un brouillon sans source peut être supprimé explicitement sans perdre les autres',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-orphan-discard');
 const endpoint=harness.baseUrl+'/api/projects/'+project.id+'/editor';
 try {
  await edit(page,'two.ts','export const two = 88;\n');
  await edit(page,'one.ts','export const one = 99;\n');
  const {unlinkSync}=await import('node:fs');unlinkSync(join(repo,'one.ts'));
  await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
  await page.getByRole('heading',{name:'Le fichier source est indisponible'}).waitFor();
  await page.getByRole('button',{name:'Supprimer ce brouillon',exact:true}).click();
  await page.getByRole('dialog',{name:'Supprimer ce brouillon ?'}).getByRole('button',{name:'Supprimer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Brouillon supprimé.'}).waitFor();
  assert.deepEqual((await (await page.request.get(endpoint+'/tree')).json()).draft_paths,['two.ts']);
  assert.equal((await (await page.request.get(endpoint+'/file?path=two.ts')).json()).content,'export const two = 88;\n');
  assert.equal(readFileSync(join(repo,'two.ts'),'utf8'),'export const two = 2;\n');
 }finally{await ctx.close();}
});

it('une proposition IA locale ne permet pas de sauver un brouillon dont la source est absente',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-orphan-ai-save');
 const endpoint=harness.baseUrl+'/api/projects/'+project.id+'/editor';
 try {
  const preserved='export const one = 19; // saved work\n';
  const input=await edit(page,'one.ts',preserved);
  const {unlinkSync,existsSync}=await import('node:fs');unlinkSync(join(repo,'one.ts'));
  await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
  await page.getByRole('heading',{name:'Le fichier source est indisponible'}).waitFor();
  await input.press('Tab');assert.equal(await input.inputValue(),preserved,'Tab must not modify read-only recovered text');
  await page.route('**/api/editor/ai-edit',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({edited:'export const one = 190; // unpersisted suggestion\n'})}));
  await page.getByRole('textbox',{name:'IA boby — édite ce fichier',exact:true}).fill('Prépare une autre version');
  await page.getByRole('button',{name:"Demander à l'IA",exact:true}).click();
  await page.getByRole('button',{name:'Appliquer',exact:true}).click();
  assert.match(await input.inputValue(),/unpersisted suggestion/);
  assert.ok(await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).isDisabled());
  let saves=0;
  page.on('request',r=>{if(r.method()==='POST'&&/\/editor\/file(?:\/reconcile)?$/.test(r.url()))saves++;});
  await input.press('Control+s');await input.press('Meta+s');
  assert.equal((await (await page.request.get(endpoint+'/file?path=one.ts')).json()).content,preserved);
  assert.equal(saves,0);assert.equal(existsSync(join(repo,'one.ts')),false);
  await page.getByRole('button',{name:'Comparer avec le dépôt',exact:true}).click();
  await page.getByRole('dialog',{name:'Abandonner les modifications ?'}).getByRole('button',{name:'Abandonner et ouvrir',exact:true}).click();
  await page.waitForFunction(value=>document.querySelector('textarea[aria-label="Éditeur de code — one.ts"]')?.value===value,preserved);
 }finally{await ctx.close();}
});

it('Studio : vérifier, approuver et appliquer sont trois actes distincts, les échecs restent visibles',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-verification-actions');
 try {
  await edit(page,'one.ts','export const one = 80;\n');
  await page.getByRole('button',{name:'Préparer la revue',exact:true}).click();
  const region=page.getByRole('region',{name:'Propositions du projet'});
  const verify=region.getByRole('button',{name:'Vérifier cette proposition',exact:true});await verify.waitFor();
  const endpoint=harness.baseUrl+'/api/projects/'+project.id+'/editor/proposals';
  const source=(await (await page.request.get(endpoint)).json()).proposals[0];
  const verified={...source,id:'fixture-verified-copy',title:'Copie vérifiée fixture',verification:'verified',status:'pending'};
  let failVerify=true,failApprove=true,failApply=true;const actions=[];
  let rows=[source];
  await page.route('**/api/projects/*/editor/proposals',route=>route.request().method()==='GET'
   ?route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({proposals:rows})}):route.continue());
  await page.route('**/api/projects/*/editor/proposals/*/verify',route=>{
   assert.deepEqual(route.request().postDataJSON(),{});actions.push('verify');
   if(failVerify)return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'fixture test échoué'})});
   rows=[verified,{...source,verified_patch_id:verified.id}];
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({patch:verified,applied:false,verification:{summary:'fixture transport only'}})});
  });
  await page.route('**/api/patches/fixture-verified-copy/approve',route=>{
   assert.deepEqual(route.request().postDataJSON(),{});actions.push('approve');
   if(failApprove)return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'fixture approbation refusée'})});
   verified.status='approved';
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,applied:false})});
  });
  await page.route('**/api/patches/fixture-verified-copy/apply',route=>{
   assert.deepEqual(route.request().postDataJSON(),{});actions.push('apply');
   return route.fulfill({status:failApply?409:200,contentType:'application/json',body:JSON.stringify(failApply?{error:'fixture application refusée'}:{ok:true,applied:true,commitSha:'a'.repeat(40)})});
  });
  await verify.click();
  await page.getByRole('status').filter({hasText:'fixture test échoué'}).waitFor();
  assert.equal(await region.getByRole('button',{name:'Approuver ces changements',exact:true}).count(),0);
  failVerify=false;await verify.click();
  const approve=region.getByRole('button',{name:'Approuver ces changements',exact:true});await approve.waitFor();
  assert.deepEqual(actions,['verify','verify']);
  await region.getByRole('button',{name:source.title+' · à relire',exact:true}).click();
  await region.getByRole('button',{name:'Ouvrir la copie vérifiée',exact:true}).click();
  await approve.waitFor();
  if(process.env.BOBY_STUDIO_PROOF_DIR) await page.screenshot({path:join(process.env.BOBY_STUDIO_PROOF_DIR,'studio-verified-desktop.png'),fullPage:true});
  assert.equal(await region.getByRole('button',{name:'Appliquer les changements approuvés',exact:true}).count(),0);
  await approve.click();await page.getByRole('status').filter({hasText:'fixture approbation refusée'}).waitFor();
  assert.ok(await approve.isEnabled());
  assert.equal(await region.getByRole('button',{name:'Appliquer les changements approuvés',exact:true}).count(),0);
  failApprove=false;
  await approve.click();const apply=region.getByRole('button',{name:'Appliquer les changements approuvés',exact:true});await apply.waitFor();
  assert.deepEqual(actions,['verify','verify','approve','approve']);
  await apply.click();await page.getByRole('status').filter({hasText:'fixture application refusée'}).waitFor();
  assert.ok(await apply.isVisible());failApply=false;await apply.click();
  await region.getByText('Application réussie · commit aaaaaaaaaaaa',{exact:true}).waitFor();
  if(process.env.BOBY_STUDIO_PROOF_DIR) {
   await page.setViewportSize({width:390,height:844});await region.scrollIntoViewIfNeeded();
   await page.screenshot({path:join(process.env.BOBY_STUDIO_PROOF_DIR,'studio-applied-mobile.png'),fullPage:true,animations:'disabled'});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const mobileBounds=await region.boundingBox();assert.ok(mobileBounds.x>=0&&mobileBounds.x+mobileBounds.width<=390,'review must fit the mobile viewport');
  }
  assert.equal(await apply.count(),0);assert.deepEqual(actions,['verify','verify','approve','approve','apply','apply']);
  // Browser responses are explicit fixtures. Real Docker/Git proof lives in projects/live.
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 }finally{await ctx.close();}
});


it('review25: unsaved text survives Studio tabs and project switches',async()=>{
 const {ctx,page,repo,project}=await projectPage('studio-unsaved');
 try {
  const other=await (await page.request.post(harness.baseUrl+'/api/projects',{data:{name:'Autre saisie',slug:'studio-unsaved-other'}})).json();
  await page.reload();await openStudio(page);
  await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true});
  const text='export const one = 91; // unsaved\n';await input.fill(text);
  await page.getByRole('navigation',{name:'Surfaces du Studio'}).getByRole('button',{name:/^Mémoire/}).click();
  await page.getByRole('navigation',{name:'Surfaces du Studio'}).getByRole('button',{name:/^Code/}).click();
  // Reopening the file exposes the original bug without relying on a locator timeout.
  if(await input.count()===0)await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  assert.equal(await input.inputValue(),text,'Studio tab change lost local text');
  await page.getByRole('button',{name:/^Changer de projet/}).click();
  const change = page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/conversations');
  await page.getByRole('menuitem',{name:'Autre saisie',exact:true}).click();
  await change;
  await goTo(page, 'Studio');
  await page.getByText('Fichiers du projet « Autre saisie ». Brouillons conservés, puis proposition à relire.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Éditeur de code — aucun fichier ouvert',exact:true}).count(),1);
  assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),true,'hidden unsaved project must still warn');
  await page.getByRole('button',{name:/^Changer de projet/}).click();
  await page.getByRole('menuitem',{name:project.name,exact:true}).click();
  await goTo(page, 'Studio');
  await input.waitFor();assert.equal(await input.inputValue(),text);
  assert.equal((await (await page.request.get(harness.baseUrl+'/api/projects/'+project.id+'/editor/file?path=one.ts')).json()).draft_version,0);
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Brouillon enregistré : one.ts'}).waitFor();
  assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),false);
  await page.reload();await openStudio(page);await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  assert.equal(await input.inputValue(),text);
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 } finally {await ctx.close();}
});


it('review26: delayed file reads cannot erase newer text or a remounted session',async()=>{
 const {ctx,page,repo}=await projectPage('studio-delayed-read');
 let release;
 try {
  const one=page.locator('.editor-panel__file').filter({hasText:'one.ts'});
  const two=page.locator('.editor-panel__file').filter({hasText:'two.ts'});
  const input=page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true});
  const tabs=page.getByRole('navigation',{name:'Surfaces du Studio'});
  await one.click();await input.waitFor();
  for(const mode of ['remount','typing','ai']){
   const remount=mode==='remount';
   const text='export const one = '+({remount:126,typing:127,ai:128}[mode])+'; // newer local text\n';
   if(mode==='ai'){
    await page.route('**/api/editor/ai-edit',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({edited:text})}));
    await page.getByRole('textbox',{name:'IA boby — édite ce fichier',exact:true}).fill('Prépare une autre version');
    await page.getByRole('button',{name:"Demander à l'IA",exact:true}).click();
    await page.getByRole('button',{name:'Appliquer',exact:true}).waitFor();
   }
   let entered;const started=new Promise(r=>{entered=r;});const blocked=new Promise(r=>{release=r;});
   const pattern='**/api/projects/*/editor/file?path=two.ts';
   await page.route(pattern,async route=>{
    const response=await route.fetch();entered();await blocked;await route.fulfill({response});
   });
   await two.click();await started;
   if(remount){await tabs.getByRole('button',{name:/^Mémoire/}).click();await tabs.getByRole('button',{name:/^Code/}).click();}
   if(mode==='ai')await page.getByRole('button',{name:'Appliquer',exact:true}).click();
   else await input.fill(text);
   const completed=page.waitForResponse(r=>r.url().endsWith('/editor/file?path=two.ts'));
   release();await (await completed).finished();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.equal(await page.getByRole('textbox',{name:/Éditeur de code/}).inputValue(),text,'late read must not replace newer input');
   assert.equal(await input.count(),1,'the selected file must not change');
   assert.equal(await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).isEnabled(),true);
   await page.unroute(pattern);
   await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();
   await page.getByRole('status').filter({hasText:'Brouillon enregistré : one.ts'}).waitFor();
  }
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
  assert.equal(readFileSync(join(repo,'two.ts'),'utf8'),'export const two = 2;\n');
 } finally {release?.();await ctx.close();}
});


it('review28: preparing a proposal cannot erase an AI edit accepted during its response',async()=>{
 const {ctx,page,repo}=await projectPage('studio-proposal-ai-race');let release;
 try{
  const saved='export const one = 228; // saved draft\n', ai='export const one = 229; // newer AI edit\n';
  const input=await edit(page,'one.ts',saved);
  await page.route('**/api/editor/ai-edit',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({edited:ai})}));
  await page.getByRole('textbox',{name:'IA boby — édite ce fichier',exact:true}).fill('Prépare une version suivante');
  await page.getByRole('button',{name:"Demander à l'IA",exact:true}).click();
  const apply=page.getByRole('button',{name:'Appliquer',exact:true});await apply.waitFor();
  let entered;const started=new Promise(r=>{entered=r;}),blocked=new Promise(r=>{release=r;});
  const pattern='**/api/projects/*/editor/proposals';
  await page.route(pattern,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   const response=await route.fetch();entered();await blocked;await route.fulfill({response});
  });
  await page.getByRole('button',{name:'Préparer la revue',exact:true}).click();await started;
  const accepted=await apply.isEnabled();if(accepted)await apply.click();
  const reply=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/editor/proposals'));
  release();await reply;
  await page.getByRole('status').filter({hasText:'Proposition conservée'}).waitFor();
  assert.equal(await input.inputValue(),accepted?ai:'export const one = 1;\n','accepted newer text must survive proposal completion');
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
  await page.unroute(pattern);
 }finally{release?.();await ctx.close();}
});

it('review28: unreadable directory keeps saved drafts reachable after browser reload',async()=>{
 const {ctx,page,repo}=await projectPage('studio-unreadable-tree');
 const blocked=join(repo,'unreadable');
 try{
  const text='export const one = 230; // preserved despite unreadable tree\n';
  await edit(page,'one.ts',text);
  mkdirSync(blocked);chmodSync(blocked,0);
  await page.reload();await openStudio(page);
  await page.getByRole('status').filter({hasText:'Arborescence indisponible'}).waitFor();
  assert.equal(await page.locator('.editor-panel__file').count(),0);
  await page.getByRole('region',{name:'Brouillons conservés'}).getByRole('button',{name:'one.ts',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true}).inputValue(),text);
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 }finally{chmodSync(blocked,0o755);await ctx.close();}
});

it('review25: save in flight survives remount and logout discards only after confirmation',async()=>{
 const {ctx,page,repo}=await projectPage('studio-unsaved-inflight');
 let release;
 try {
  await page.locator('.editor-panel__file').filter({hasText:'one.ts'}).click();
  const input=page.getByRole('textbox',{name:'Éditeur de code — one.ts',exact:true});
  const tabs=page.getByRole('navigation',{name:'Surfaces du Studio'});
  await input.fill('export const one = 92; // pending save\n');
  let entered;const started=new Promise(r=>{entered=r;});const blocked=new Promise(r=>{release=r;});
  const pattern='**/api/projects/*/editor/file';
  await page.route(pattern,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   const response=await route.fetch();entered();await blocked;await route.fulfill({response});
  });
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();await started;
  await tabs.getByRole('button',{name:/^Mémoire/}).click();await tabs.getByRole('button',{name:/^Code/}).click();
  assert.equal(await input.inputValue(),'export const one = 92; // pending save\n');
  assert.ok(await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).isDisabled());
  await input.fill('MUST NOT REPLACE PENDING SAVE');assert.equal(await input.inputValue(),'export const one = 92; // pending save\n');
  release();await page.getByRole('status').filter({hasText:'Brouillon enregistré : one.ts'}).waitFor();await page.unroute(pattern);
  await input.fill('export const one = 93; // unsaved after save\n');
  await goTo(page, "Réglages");
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Compte", exact: true }).click();
      await page.getByRole('button',{name:'Se déconnecter',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Quitter avec une saisie non enregistrée ?',exact:true});
  await dialog.getByRole('button',{name:'Annuler',exact:true}).click();await openStudio(page);
  assert.equal(await input.inputValue(),'export const one = 93; // unsaved after save\n');
  let enteredLate;const lateStarted=new Promise(r=>{enteredLate=r;});const lateBlocked=new Promise(r=>{release=r;});
  await page.route(pattern,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   const response=await route.fetch();enteredLate();await lateBlocked;await route.fulfill({response});
  });
  await page.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();await lateStarted;
  await goTo(page, "Réglages");await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Compte", exact: true }).click();
      await page.getByRole('button',{name:'Se déconnecter',exact:true}).click();
  const logout=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/auth/logout'));
  await dialog.getByRole('button',{name:'Me déconnecter',exact:true}).click();await logout;
  // Observe completion of the delayed save after the authentication boundary.
  const late=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/editor/file'));
  release();await late;await page.unroute(pattern);
  assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),false);
  assert.equal(readFileSync(join(repo,'one.ts'),'utf8'),'export const one = 1;\n');
 } finally {release?.();await ctx.close();}
});
