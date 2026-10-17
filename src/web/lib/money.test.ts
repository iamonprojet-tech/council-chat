import { strict as assert } from "node:assert";
import { test } from "node:test";
import { convert, currencyOptions, formatMoney, fxNote, moneyDetail, parseFxReply, showMoney, type FxRates } from "./money.ts";

const N = "\u00A0";
const FX: FxRates = { date: "2026-10-14", rates: { USD: 1.1195, GBP: 0.84385, CNY: 7.4925 }, last_known: false };
const ANTHROPIC = { label: "Anthropic", currency: "USD" };
const DEEPSEEK = { label: "DeepSeek", currency: null };

test("formatMoney : fr-FR, symbole après le nombre, milliers, jamais « 0,00 » pour un positif", () => {
  assert.equal(formatMoney(2.84, "EUR"), `2,84${N}€`);
  assert.deepEqual([formatMoney(2.84, "USD"), formatMoney(2.84, "CHF")], [`2,84${N}$`, `2,84${N}CHF`]);
  assert.equal(formatMoney(1410, "GBP"), `1\u202F410,00${N}£`);
  assert.equal(formatMoney(0.001, "USD"), `moins de 0,01${N}$`);
  assert.equal(formatMoney(-2, "EUR"), `−2,00${N}€`);
});

test("parseFxReply : réponse de /api/fx/rates validée ; devises de facturation gardées même sans taux", () => {
  const billing = { claude: ANTHROPIC, deepseek: DEEPSEEK, bad: { label: "x", currency: "usd" }, nul: null };
  const reply = { ok: true, base: "EUR", source: "BCE", date: "2026-10-14", rates: { USD: 1.1195, bad: 2, ABC: 3, GBP: -1, CHF: "0.9", EUR: 1 }, read_at: "x", last_known: true, billing };
  assert.deepEqual(parseFxReply(reply), { fx: { date: "2026-10-14", rates: { USD: 1.1195 }, last_known: true }, billing: { claude: ANTHROPIC, deepseek: DEEPSEEK } });
  assert.deepEqual(parseFxReply({ ok: false, error: "Aucun taux", billing }), { fx: null, billing: { claude: ANTHROPIC, deepseek: DEEPSEEK } });
  assert.deepEqual(parseFxReply(null), { fx: null, billing: {} });
  for (const bad of [{ base: "USD" }, { source: "autre" }, { date: "14/10/2026" }, { date: "2026-02-31" }, { rates: null }, { last_known: "non" }, { rates: { usd: 1 } }, { rates: { GBP: 0.8 } }, { rates: { ABC: 1, GBP: 0.8 } }]) {
    assert.equal(parseFxReply({ ...reply, ...bad }).fx, null, JSON.stringify(bad));
  }
});

test("currencyOptions : EUR, USD, devises du flux BCE et choix enregistré", () => {
  assert.deepEqual(currencyOptions(FX, null), ["CNY", "EUR", "GBP", "USD"]);
  assert.deepEqual(currencyOptions(null, "CHF"), ["CHF", "EUR", "USD"]);
});

test("convert : USD→EUR = montant / taux USD ; autre→autre par l'euro ; sinon null", () => {
  assert.equal(convert(1.1195, "USD", "EUR", FX), 1);
  assert.equal(convert(2, "EUR", "USD", FX), 2.239);
  assert.ok(Math.abs(convert(1.1195, "USD", "GBP", FX)! - 0.84385) < 1e-12);
  assert.equal(convert(5, "EUR", "EUR", FX), null);
  assert.equal(convert(5, "USD", "EUR", null), null);
  assert.equal(convert(5, "USD", "CHF", FX), null);
});

test("showMoney : converti = estimation, origine facturée, date du taux", () => {
  const s = showMoney(2.84, "USD", "EUR", FX, ANTHROPIC);
  assert.deepEqual(s, { text: `2,54${N}€`, estimate: true, origin: `facturé 2,84${N}$ par Anthropic`, rate: "taux BCE du 14 oct. 2026", unconverted: false });
  assert.equal(moneyDetail(s), `estimation · facturé 2,84${N}$ par Anthropic · taux BCE du 14 oct. 2026`);
  assert.equal(fxNote({ ...FX, last_known: true }), "taux BCE du 14 oct. 2026 (dernier taux connu)");
  // Fournisseur qui ne facture pas (ou pas sûrement) dans la devise du montant : pas de « facturé par ».
  assert.equal(showMoney(2.84, "USD", "EUR", FX, DEEPSEEK).origin, `montant d'origine 2,84${N}$`);
  assert.equal(showMoney(2.84, "USD", "EUR", FX).origin, `montant d'origine 2,84${N}$`);
});

test("showMoney : même devise sans conversion ; aucun taux = repli en devise d'origine", () => {
  assert.deepEqual(showMoney(2.84, "USD", "USD", FX, ANTHROPIC), { text: `2,84${N}$`, estimate: false, origin: `facturé 2,84${N}$ par Anthropic`, rate: null, unconverted: false });
  const none = showMoney(2.84, "USD", "EUR", null, ANTHROPIC);
  assert.deepEqual([none.text, none.estimate, none.unconverted], [`2,84${N}$`, false, true]);
  assert.equal(moneyDetail(none), `facturé 2,84${N}$ par Anthropic · devise d'origine, aucun taux BCE`);
  assert.equal(moneyDetail(showMoney(3, "EUR", "EUR", FX)), "");
});

test("repère API : quatre décimales gardent deux prix EUR distincts et aucun faux zéro", () => {
  const fx = { ...FX, rates: { USD: 1.1 } };
  const opus = showMoney(0.0144, "USD", "EUR", fx, undefined, 4);
  const sonnet = showMoney(0.0072, "USD", "EUR", fx, undefined, 4);
  assert.equal(opus.text, `0,0131${N}€`);
  assert.equal(sonnet.text, `0,0065${N}€`);
  assert.notEqual(opus.text, sonnet.text);
  assert.match(moneyDetail(opus), /montant d'origine 0,0144.*\$.*taux BCE/);
  assert.equal(formatMoney(0.000001, "USD", 4), `moins de 0,0001${N}$`);
  assert.equal(formatMoney(-0.001, "USD", 4), `−0,0010${N}$`);
  assert.equal(showMoney(0.0144, "USD", "EUR", null, undefined, 4).text, `0,0144${N}$`);
});
