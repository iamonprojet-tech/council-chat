import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { test } from 'node:test';
import { startHarness } from './harness.mjs';

test('L09 : raccourcis web, recherche native et filtre distinct', { timeout: 120000 }, async () => {
  const h = await startHarness({ port: 9079, fixtureConnector: true });
  try {
    for (const [theme, width, height] of [['light',1440,900],['dark',1440,900],['light',390,844],['dark',390,844]]) {
      const { ctx, page } = await h.newPage({ width, height });
      try {
        await page.evaluate(t => localStorage.setItem("boby.claudeTheme", t), theme);
        await page.reload({ waitUntil: "networkidle" });
        const menu = page.getByRole('button', { name: 'Ouvrir le menu' });
        if (await menu.isVisible()) await menu.click();
        if (process.env.L09_CAPTURES) {
          mkdirSync(process.env.L09_CAPTURES, { recursive: true });
          await page.screenshot({ path: `${process.env.L09_CAPTURES}/${theme}-${width}.png` });
        }
        if (process.env.L09_BEFORE) continue;
        const prevented = await page.evaluate(() => {
          const event = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true });
          window.dispatchEvent(event); return event.defaultPrevented;
        });
        assert.equal(prevented, false, '⌘F reste au navigateur');
        await page.keyboard.press('ControlOrMeta+Shift+F');
        assert.equal(await page.getByRole('searchbox', { name: /Filtrer les discussions/ }).evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('ControlOrMeta+Shift+Enter');
        await page.locator('.v2-composer textarea').waitFor();
        for (const [key, name] of [['1','Accueil'],['2','À valider'],['3','Discussions'],['4','Travaux'],['5','Bibliothèque']]) {
          await page.keyboard.press(`ControlOrMeta+Alt+${key}`);
          if (await menu.isVisible()) await menu.click();
          assert.equal(await page.getByRole('navigation', { name: 'Espaces', exact: true }).getByRole('button', { name: new RegExp(`^${name}`) }).getAttribute('aria-current'), 'page');
        }
        await page.keyboard.press('ControlOrMeta+Alt+,');
        await page.getByRole('heading', { name: 'Réglages', exact: true }).first().waitFor();
        assert.equal(await page.getByText(/Mode Focus activé/).count(), 0);
      } finally { await ctx.close(); }
    }
  } finally { await h.close(); }
});
