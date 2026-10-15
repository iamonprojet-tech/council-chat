// Taux BCE : parseur borné, cache 24 h, repli daté persistant, réponse sans taux, route authentifiée.
// Fetch toujours injecté : aucun appel réseau.
import "../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { beforeEach, test } from "node:test";
import Fastify from "fastify";

const { db, getSetting } = await import("../db.ts");
const { ECB_DAILY_URL, _setFxFetchForTest, getFxRates, parseEcbDaily } = await import("./fx.ts");
const { registerUsageRoutes } = await import("../routes/usage.ts");

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
	<gesmes:subject>Reference rates</gesmes:subject>
	<Cube>
		<Cube time='2026-10-14'>
			<Cube currency='USD' rate='1.1195'/>
			<Cube currency='GBP' rate='0.84385'/>
			<Cube currency='CNY' rate='7.4925'/>
		</Cube>
	</Cube>
</gesmes:Envelope>`;
const RATES = { USD: 1.1195, GBP: 0.84385, CNY: 7.4925 };
const T0 = Date.parse("2026-10-15T10:00:00Z");
const H = 3600_000;

const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
function serve(body: () => Response): void {
  _setFxFetchForTest((async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return body();
  }) as typeof fetch);
}
const ok = (text: string): Response => new Response(text, { status: 200 });

beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key = 'fx.ecb.last'").run();
  calls.length = 0;
});

test("parseEcbDaily : date et taux du flux officiel ; tout écart rend le flux illisible", () => {
  assert.deepEqual(parseEcbDaily(XML), { date: "2026-10-14", rates: RATES });
  const broken = [
    XML.replace("2026-10-14", "14/10/2026"), XML.replace("2026-10-14", "2026-13-45"), XML.replace("2026-10-14", "2026-02-31"),
    XML.replace("'1.1195'", "'-1'"), XML.replace("'1.1195'", "'0'"), XML.replace("'USD'", "'usd'"), XML.replace("'USD'", "'EUR'"), XML.replace("'GBP'", "'ABC'"),
    XML.replace("<Cube>", "<Cube><!-- <Cube currency='USD' rate='99'/> -->"), XML.replace("</Cube>\n</gesmes", "</Cube>\n<Cube time='2026-10-13'></Cube></gesmes"),
    XML.replace(/<Cube currency[^>]*>/g, ""), XML + " ".repeat(16_384), "<html>maintenance</html>",
    XML.slice(0, XML.indexOf("<Cube currency='GBP'")), XML.replace("<Cube currency='USD' rate='1.1195'/>", ""),
  ];
  for (const xml of broken) assert.equal(parseEcbDaily(xml), null, xml.slice(-80));
  assert.equal(parseEcbDaily(XML.replace("<Cube>", "<Cube><Cube currency='USD' rate='99'/>"))?.rates.USD, 1.1195, "taux hors du bloc daté ignoré");
});

test("lecture : URL officielle sans redirection, cache 24 h, persistée en base", async () => {
  serve(() => ok(XML));
  const r = await getFxRates(T0);
  assert.deepEqual(r, { ok: true, base: "EUR", source: "BCE", date: "2026-10-14", rates: RATES, read_at: new Date(T0).toISOString(), last_known: false });
  assert.deepEqual([calls.length, calls[0]!.url, calls[0]!.init!.redirect, calls[0]!.init!.signal instanceof AbortSignal], [1, ECB_DAILY_URL, "error", true]);
  assert.deepEqual((await getFxRates(T0 + 23 * H)).ok, true);
  assert.equal(calls.length, 1, "dans les 24 h, aucun nouvel appel");
  assert.equal(JSON.parse(getSetting("fx.ecb.last")!).date, "2026-10-14");
  // Lectures simultanées après 24 h : un seul appel.
  await Promise.all([getFxRates(T0 + 25 * H), getFxRates(T0 + 25 * H)]);
  assert.equal(calls.length, 2);
});

test("échec après 24 h : dernier taux connu, avec sa date, relu en base après redémarrage", async () => {
  serve(() => ok(XML));
  await getFxRates(T0);
  serve(() => new Response("panne", { status: 503 })); // « redémarrage » : cache mémoire vidé
  const r = await getFxRates(T0 + 25 * H);
  assert.equal(calls.length, 2);
  assert.deepEqual(r.ok && [r.date, r.last_known, r.rates.USD], ["2026-10-14", true, 1.1195]);
  // Pas de nouvel appel avant 10 min après un échec.
  await getFxRates(T0 + 25 * H + 60_000);
  assert.equal(calls.length, 2);
});

test("sans aucun taux : réponse explicite ; flux trop gros, illisible ou injoignable refusé", async () => {
  for (const make of [
    () => ok(XML + "<!--" + "x".repeat(20_000) + "-->"),
    () => ok("<html>maintenance</html>"),
    () => { throw new TypeError("fetch failed"); },
  ]) {
    serve(make);
    assert.deepEqual(await getFxRates(T0), { ok: false, error: "Aucun taux de change BCE disponible pour le moment." });
  }
  assert.equal(getSetting("fx.ecb.last"), null);
  // Valeur en base corrompue ou sans USD (même fraîche) : ignorée.
  db.prepare("INSERT INTO settings (key, value) VALUES ('fx.ecb.last', ?)").run(JSON.stringify({ date: "2026-10-14", rates: { GBP: 0.8 }, read_at: new Date(T0).toISOString() }));
  serve(() => new Response("", { status: 500 }));
  assert.equal((await getFxRates(T0)).ok, false);
});

test("route GET /api/fx/rates : 401 sans session, taux sinon, sans cache HTTP", async () => {
  serve(() => ok(XML));
  const app = Fastify();
  registerUsageRoutes(app, { isAuthed: (req) => req.headers.cookie === "session=ok", quotaConnectors: () => [] });
  await app.ready();
  try {
    assert.equal((await app.inject({ method: "GET", url: "/api/fx/rates" })).statusCode, 401);
    const res = await app.inject({ method: "GET", url: "/api/fx/rates", headers: { cookie: "session=ok" } });
    assert.deepEqual([res.statusCode, res.headers["cache-control"], res.json().ok, res.json().date, res.json().rates], [200, "no-store", true, "2026-10-14", RATES]);
    assert.deepEqual(res.json().billing.claude, { label: "Anthropic", currency: "USD" });
    assert.equal(res.json().billing.deepseek_api.currency, null, "devise selon le compte : non affirmée");
    // Hors fetch injecté, aucun appel réseau sous NODE_ENV=test ; sans aucun taux, la devise de facturation reste lisible.
    _setFxFetchForTest(null);
    db.prepare("DELETE FROM settings WHERE key = 'fx.ecb.last'").run();
    const none = (await app.inject({ method: "GET", url: "/api/fx/rates", headers: { cookie: "session=ok" } })).json();
    assert.deepEqual([none.ok, none.billing.codex.currency], [false, "USD"]);
  } finally {
    await app.close();
  }
});
