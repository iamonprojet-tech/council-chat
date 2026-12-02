// Spec 019 : le réglage décide de l’écran, de son onglet et de sa destination dans la palette.
import { strict as assert } from 'node:assert';
import { after, before, it } from 'node:test';
import { startHarness } from './harness.mjs';
import { goTo } from './nav.mjs';

let harness;
before(async () => { harness = await startHarness({ port: 9536 }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

for (const expert of [false, true]) {
  it(`Ma journée, mode ${expert ? 'Expert' : 'Simple'} : l’onglet et la palette suivent le réglage`, { timeout: 90_000 }, async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const set = async (key, value) => {
        const res = await page.request.post(`${harness.baseUrl}/api/settings/features`, { data: { key, value } });
        assert.equal((await res.json()).ok, true);
      };
      await set('ui.expert.enabled', expert);
      for (const enabled of [false, true, false]) {
        await set('day.screen.enabled', enabled);
        await page.reload({ waitUntil: 'networkidle' });
        await goTo(page, 'Tableau de bord');
        await page.getByRole('heading', { name: 'Tableau de bord' }).waitFor();
        const entry = page.getByRole('button', { name: 'Ma journée', exact: true });
        assert.equal(await entry.count(), Number(enabled));
        await page.keyboard.press('ControlOrMeta+k');
        const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
        await palette.getByRole('textbox').fill('Ma journée');
        const destination = palette.getByRole('button', { name: /^↗ Ma journée / });
        assert.equal(await destination.count(), Number(enabled));
        if (enabled) {
          await destination.click();
          await page.getByRole('heading', { name: 'Ma journée' }).waitFor();
        } else {
          await page.keyboard.press('Escape');
        }
      }
    } finally { await ctx.close(); }
  });
}
