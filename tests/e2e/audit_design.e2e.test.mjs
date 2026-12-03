import { strict as assert } from 'node:assert';
import { after, before, it } from 'node:test';
import { startHarness } from './harness.mjs';
import { expert, goTo } from './nav.mjs';

let harness;
let rendererBrowser;
before(async () => {
  harness = await startHarness({ port: 9567, fixtureConnector: true });
  const { ctx } = await harness.newPage({ readySelector: '.v2-tbar__title' });
  rendererBrowser = ctx.browser();
  await ctx.close();
}, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

// Le mode choisi est gardé par le serveur de laboratoire : le test du mode Simple passe avant celui du mode Expert.
it('Accueil simple : sous « Tout voir », le bureau utilise le total des décisions, même sans IA identifiée', async () => {
  const { ctx, page } = await harness.newPage();
  try {
    const day = await (await page.request.get(`${harness.baseUrl}/api/day`)).json();
    let total = 0;
    await page.route('**/api/day', route => route.fulfill({ json: { ...day, to_validate: { ...day.to_validate, total } } }));
    for (total of [0, 1, 7]) {
      // Quitter l'Accueil force sa relecture du total.
      await goTo(page, 'Discussions');
      await goTo(page, 'Tableau de bord');
      // Mode Simple : pas de bouton des demandes, la scène du bureau est rangée sous « Tout voir ».
      await page.getByRole('button', { name: 'Confier un projet', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: /vous attend|Rien ne vous attend/ }).count(), 0);
      const tout = page.getByText('Tout voir', { exact: true });
      const office = page.getByRole('region', { name: 'Votre bureau, en direct' });
      if (!(await office.isVisible())) await tout.click();
      const rosterLabel = total === 0 ? 'Aucune demande à valider' : total === 1 ? '1 demande à valider' : '7 demandes à valider';
      await office.getByText(rosterLabel, { exact: true }).waitFor();
    }
  } finally { await page.unrouteAll({ behavior: 'wait' }); await ctx.close(); }
});

it('Accueil : le bureau utilise le total des décisions, même sans IA identifiée, et le bouton les ouvre avant la scène', async () => {
  const { ctx, page } = await harness.newPage();
  try {
    // Les autres routes et le reste de /api/day restent ceux du serveur de laboratoire.
    const day = await (await page.request.get(`${harness.baseUrl}/api/day`)).json();
    let total = 0;
    await page.route('**/api/day', route => route.fulfill({ json: { ...day, to_validate: { ...day.to_validate, total } } }));
    // Le bouton des demandes et la scène du bureau sont ceux de l'Accueil complet : le mode Simple les range sous « Tout voir ».
    await expert(page);
    for (total of [0, 1, 7]) {
      await goTo(page, 'Tableau de bord');
      const actionLabel = total === 0 ? 'Rien ne vous attend' : total === 1 ? '1 demande vous attend' : '7 demandes vous attendent';
      const action = page.getByRole('button', { name: actionLabel, exact: true });
      await action.waitFor();
      const office = page.getByRole('region', { name: 'Votre bureau, en direct' });
      const rosterLabel = total === 0 ? 'Aucune demande à valider' : total === 1 ? '1 demande à valider' : '7 demandes à valider';
      await office.getByText(rosterLabel, { exact: true }).waitFor();
      assert.ok((await action.boundingBox()).y < (await office.boundingBox()).y);
      await action.click();
      await page.getByRole('heading', { level: 1, name: 'À valider', exact: true }).waitFor();
      // Seul le compteur varie : la liste de demandes du serveur est vide dans les trois essais.
      await page.getByText('Rien à valider.', { exact: true }).waitFor();
    }
  } finally { await page.unrouteAll({ behavior: 'wait' }); await ctx.close(); }
});

it('Service : un seul appel à ajouter, et le champ adresse obligatoire porte le focus et son nom visible', async () => {
  const { ctx, page } = await harness.newPage({ width: 390, height: 844 });
  try {
    await goTo(page, 'Services connectés');
    const add = page.getByRole('button', { name: /^Ajouter un (premier )?service$/ });
    await add.first().waitFor();
    assert.equal(await add.count(), 1);
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Ajouter un service' });
    const address = dialog.getByRole('textbox', { name: 'Adresse du service', exact: true });
    await address.waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'mcp-service-endpoint');
    await dialog.getByRole('textbox', { name: 'Nom', exact: true }).focus();
    await dialog.getByText('Adresse du service', { exact: true }).click();
    assert.equal(await address.evaluate(el => el === document.activeElement && el.required), true);
    await page.keyboard.press('Escape');
    assert.equal(await add.evaluate(el => el === document.activeElement), true);
  } finally { await ctx.close(); }
});

it('Desktop : après un rejet du pont, la clé est effacée, une alerte est lisible et le formulaire peut être renvoyé', async () => {
  const ctx = await rendererBrowser.newContext();
  const page = await ctx.newPage();
  try {
    await page.addInitScript(() => {
      window.bobyDesktop = { tokenInfo: async () => '', submitToken: async () => { throw Error('Essai technique'); } };
    });
    await page.goto(new URL('../../desktop/pages/token.html', import.meta.url).href);
    const field = page.locator('input[type=password]');
    await field.fill('valeur-locale-fictive');
    await field.press('Enter');
    await page.getByRole('alert').waitFor();
    assert.match(await page.getByRole('alert').innerText(), /réessayer/);
    assert.equal(await field.inputValue(), '');
    assert.equal(await field.evaluate(el => el === document.activeElement), true);
    assert.ok(await page.getByRole('button', { name: /Continuer/ }).isEnabled());
  } finally { await ctx.close(); }
});

it('Desktop : le groupe radio change de cible aux flèches et conserve un seul arrêt de tabulation', async () => {
  const ctx = await rendererBrowser.newContext();
  const page = await ctx.newPage();
  try {
    await page.addInitScript(() => {
      const state = { target: 'online', cage: 'a-preparer', shortcutIsDefault: true };
      window.bobyDesktop = { settings: async () => state, setTarget: async target => Object.assign(state, { target }) };
    });
    await page.goto(new URL('../../desktop/pages/settings.html', import.meta.url).href);
    const online = page.getByRole('radio', { name: 'En ligne' });
    const local = page.getByRole('radio', { name: 'Sur ce Mac' });
    await online.focus();
    for (const [key, next, other] of [['ArrowRight', local, online], ['ArrowLeft', online, local]]) {
      await page.keyboard.press(key);
      await next.evaluate(el => { if (el !== document.activeElement) throw Error('Focus incorrect'); });
      assert.equal(await next.getAttribute('aria-checked'), 'true');
      assert.equal(await next.evaluate(el => el.tabIndex), 0);
      assert.equal(await other.evaluate(el => el.tabIndex), -1);
    }
  } finally { await ctx.close(); }
});
