import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { test } from 'node:test';
import { startHarness } from './harness.mjs';

test('L10 : destinations françaises et gates de la palette', { timeout: 120000 }, async () => {
 const h = await startHarness({ port: 9080, fixtureConnector: true });
 try {
  for (const [theme,width,height] of [['light',1440,900],['dark',1440,900],['light',390,844],['dark',390,844]]) {
   const { ctx,page } = await h.newPage({ width,height });
   page.setDefaultTimeout(5000);
   try {
    await page.evaluate(t => document.documentElement.dataset.theme = t, theme);
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
    if (process.env.L10_CAPTURES) {
     mkdirSync(process.env.L10_CAPTURES, { recursive: true });
     await page.screenshot({ path: `${process.env.L10_CAPTURES}/${theme}-${width}.png` });
    }
    if (process.env.L10_BEFORE) continue;
    for (const label of ['Accueil','Ma journée','Demandes','Discussions','Projets','Le bureau','Tâches autonomes','Routines','Catalogue','Services connectés','Ce que boby a appris','Réglages']) {
     await palette.getByRole('textbox').fill(label);
     await palette.getByRole('button', { name: new RegExp(`^↗ ${label} `) }).click();
     await palette.waitFor({ state: 'hidden' });
     await page.keyboard.press('ControlOrMeta+k');
    }
    await palette.getByRole('textbox').fill('Atelier');
    assert.equal(await palette.getByRole('button', { name: /^↗ Atelier / }).count(), 0);
    await palette.getByRole('textbox').fill('Packs');
    assert.equal(await palette.getByRole('button', { name: /^↗ Packs / }).count(), 0);
    await palette.getByRole('textbox').fill('Tout arrêter');
    await palette.getByRole('button', { name: /Tout arrêter/ }).click();
    const confirmation = page.getByRole('dialog', { name: 'Tout arrêter ?' });
    await confirmation.waitFor();
    await confirmation.getByRole('button', { name: 'Annuler' }).click();
   } finally { await ctx.close(); }
  }
 } finally { await h.close(); }
});
