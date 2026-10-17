import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startHarness } from './harness.mjs';

test('L11 : trouver un message sans son titre par la vraie route FTS', { timeout: 120000 }, async () => {
 const h = await startHarness({ port: 9081, fixtureConnector: true });
 try {
  const db = new DatabaseSync(h.dbPath);
  try {
   db.prepare("INSERT INTO conversations (id,title,mode,created_at,updated_at) VALUES (?,?,?,datetime('now'),datetime('now'))").run('l11-fil','Dossier cuisine','direct');
   db.prepare("INSERT INTO messages (id,conversation_id,role,author_id,author_name,content,created_at) VALUES (?,?,?,?,?,?,datetime('now'))").run('l11-message','l11-fil','user','user','Vous','Le devis Tournesol concerne les fenêtres.');
  } finally { db.close(); }
  for (const [theme,width,height] of [['light',1440,900],['dark',1440,900],['light',390,844],['dark',390,844]]) {
   const { ctx,page } = await h.newPage({ width,height });
   page.setDefaultTimeout(5000);
   try {
    await page.evaluate(t => localStorage.setItem("boby.claudeTheme",t),theme);
    await page.reload({waitUntil:"networkidle"});
    await page.keyboard.press('ControlOrMeta+k');
    const palette=page.getByRole('dialog',{name:'Palette de commandes'});
    await palette.getByRole('textbox').fill('Tournesol');
    if (!process.env.L11_BEFORE) await palette.getByRole('button',{name:/Dossier cuisine/}).waitFor();
    if (process.env.L11_CAPTURES) {
     mkdirSync(process.env.L11_CAPTURES,{recursive:true});
     await page.waitForTimeout(350);
     await page.screenshot({path:`${process.env.L11_CAPTURES}/${theme}-${width}.png`});
    }
    if (process.env.L11_BEFORE) continue;
    assert.match(await palette.innerText(),/devis Tournesol/);
    await palette.getByRole('button',{name:/Dossier cuisine/}).click();
    await palette.waitFor({state:'hidden'});
    await page.getByText('Le devis Tournesol concerne les fenêtres.',{exact:true}).waitFor();
    await page.keyboard.press('ControlOrMeta+k');
    await page.route('**/api/search?*',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Indisponible'})}));
    await palette.getByRole('textbox').fill('absent');
    await palette.getByRole('status').filter({hasText:/Recherche des messages indisponible/}).waitFor();
    await palette.getByRole('textbox').fill('');
    assert.equal(await palette.getByRole('button',{name:/Dossier cuisine.*Tournesol/}).count(),0);
   } finally { await ctx.close(); }
  }
 } finally { await h.close(); }
});
