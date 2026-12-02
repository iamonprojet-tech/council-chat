import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.mjs';
import { goTo } from './nav.mjs';

let h, request, first, second;
before(async () => {
  h = await startHarness({ port: Number(process.env.BOBY_PROJECT_AUDIT_PORT || 18941), fixtureConnector: true });
  const initial = await h.newPage();
  request = initial.page.request;
  async function create(name) {
    const r = await request.post(h.baseUrl + '/api/projects', { data: { name } });
    assert.equal(r.ok(), true);
    return r.json();
  }
  first = await create('Atelier poterie');
  second = await create('Librairie du quartier');
});
after(async () => { await h?.close(); });

async function openBuild(page) {
  await goTo(page, 'Projets');
  const card = page.locator('div.bg-panel.rounded-2xl').filter({ has: page.getByRole('heading', { name: first.name, exact: true }) });
  await card.getByRole('button', { name: 'Voir détails', exact: true }).click();
  return page.getByRole('dialog', { name: 'Détails du projet' }).getByRole('region', { name: 'Construction du site' });
}
const buildsPath = /\/api\/projects\/[^/]+\/builds$/;
function refused(route, error, code) {
  return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ ok: false, error, code }) });
}

test('la liste en panne distingue une erreur d’un projet absent et permet de réessayer', async () => {
  const { ctx, page } = await h.newPage();
  try {
    page.setDefaultTimeout(4500);
    const url = '**/api/projects?scope=active';
    await page.route(url, route => route.fulfill({ status: 503, json: { error: 'Lecture indisponible' } }));
    await goTo(page, 'Projets');
    await page.getByRole('alert').getByRole('button', { name: 'Réessayer' }).waitFor();
    assert.equal(await page.getByText('Aucun projet actif', { exact: false }).count(), 0);
    await page.unroute(url);
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await page.getByRole('heading', { name: first.name, exact: true }).waitFor();
  } finally { await ctx.close(); }
});

test('la mémoire conserve le souvenir lors du refus puis confirme la suppression après réessai', async () => {
  const { ctx, page } = await h.newPage();
  try {
    page.setDefaultTimeout(4500);
    const content = 'Le local ouvre à neuf heures';
    const url = h.baseUrl + '/api/user-memory';
    assert.equal((await request.post(url, { data: { content } })).ok(), true);
    await goTo(page, 'Mémoire');
    const action = page.getByRole('button', { name: `Oublier : ${content}` });
    await action.click();
    const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: 'Oublier ce souvenir' });
    const confirm = dialog.getByRole('button', { name: 'Oublier', exact: true });
    await page.route('**/api/user-memory/*', route => route.fulfill({ status: 503, json: { error: 'Suppression temporairement indisponible' } }));
    await confirm.click();
    await dialog.getByText('Suppression temporairement indisponible', { exact: true }).waitFor();
    const hasItem = async () => (await (await request.get(url)).json()).items.some(item => item.content === content);
    assert.equal(await hasItem(), true);
    await page.unroute('**/api/user-memory/*');
    await confirm.click();
    await action.waitFor({ state: 'detached' });
    assert.equal(await hasItem(), false);
  } finally { await ctx.close(); }
});

test('la construction indisponible propose une discussion uniquement pour ce motif', async () => {
  const { ctx, page } = await h.newPage();
  try {
    page.setDefaultTimeout(4500);
    const panel = await openBuild(page);
    const start = panel.getByRole('button', { name: 'Construire', exact: true });
    const fallback = panel.getByRole('button', { name: 'Construire dans une discussion' });
    // Réponse imposée : sur une machine qui a un espace isolé (CI Linux avec Docker), le vrai serveur accepterait la construction.
    await page.route(buildsPath, route => refused(route, 'L’espace isolé de construction est indisponible sur cet ordinateur.', 'sandbox_unavailable'));
    await start.click();
    await fallback.waitFor();
    await page.unroute(buildsPath);
    await page.route(buildsPath, route => refused(route, 'Cet espace isolé refuse cette commande.'));
    await start.click();
    await panel.getByText('Cet espace isolé refuse cette commande.', { exact: true }).waitFor();
    assert.equal(await fallback.count(), 0);
  } finally { await ctx.close(); }
});

for (const otherSelected of [false, true]) {
  test(`la construction ouvre et conserve la discussion sur la fiche source, contexte ${otherSelected ? 'autre' : 'aucun'}`, async () => {
    const { ctx, page } = await h.newPage({ beforeGoto: async p => {
      if (otherSelected) await p.addInitScript(id => { if (!sessionStorage.getItem('scope-initialized')) { localStorage.setItem('boby.currentProjectId', id); sessionStorage.setItem('scope-initialized', '1'); } }, second.id);
      await p.route(buildsPath, route => refused(route, 'L’espace isolé est indisponible.', 'sandbox_unavailable'));
    } });
    try {
      page.setDefaultTimeout(4500);
      const panel = await openBuild(page);
      await panel.getByRole('button', { name: 'Construire', exact: true }).click();
      const creation = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/conversations');
      await panel.getByRole('button', { name: 'Construire dans une discussion' }).click();
      const r = await creation;
      assert.equal(r.request().postDataJSON().projectId, first.id);
      const conversation = await r.json();
      assert.equal(conversation.project_id, first.id);
      await h.restartServer();
      const details = await (await request.get(h.baseUrl + '/api/projects/' + first.id)).json();
      assert.ok(details.conversations.some(c => c.id === conversation.id));
      const sibling = await (await request.get(h.baseUrl + '/api/projects/' + second.id)).json();
      assert.ok(!sibling.conversations.some(c => c.id === conversation.id));
    } finally { await ctx.close(); }
  });
}
