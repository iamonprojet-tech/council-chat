import { strict as assert } from "node:assert";
import { test } from "node:test";

import { parseTeams, pickerGroups, recapLabel, recapShort, saveTeam, teamNames } from "./ai_picker.ts";
import type { ConnectorInfo } from "./types.ts";

test("teamNames / recapLabel : mode · IA · coût, en clair", () => {
  assert.equal(teamNames([]), "aucune IA");
  assert.equal(teamNames(["Claude", "Gemini"]), "Claude, Gemini");
  assert.equal(teamNames(["Claude", "Gemini", "Kimi"]), "3 IA");
  assert.equal(recapLabel("debate", ["Claude", "Gemini", "Kimi"], "environ 0,08 $"), "Débat · 3 IA · environ 0,08 $");
  assert.equal(recapShort(3, "environ 0,08 $"), "3 IA · ≈ 0,08 $");
  assert.equal(recapShort(1, "moins de 0,01 $"), "1 IA · < 0,01 $");
  assert.equal(recapShort(2, null), "2 IA");
  assert.equal(recapLabel("direct", ["Claude"], null), "Direct · Claude");
  assert.equal(recapLabel("boby", ["Claude"], null), "boby aiguille · Claude");
});

test("parseTeams / saveTeam : stockage relu prudemment, même nom remplacé, en tête", () => {
  assert.deepEqual(parseTeams(null), []);
  assert.deepEqual(parseTeams("pas du json"), []);
  assert.deepEqual(parseTeams('{"name":"x"}'), []);
  assert.deepEqual(parseTeams('[{"name":"Devis","ids":["claude"]},{"name":"","ids":["x"]},{"name":"Vide","ids":[]},{"name":"Mauvais","ids":[1]}]'),
    [{ name: "Devis", ids: ["claude"] }]);
  const one = saveTeam([], "Mon équipe devis", ["claude", "gemini"]);
  const two = saveTeam(one, "Relances", ["kimi"]);
  assert.deepEqual(saveTeam(two, "  mon équipe DEVIS ", ["codex"]).map((t) => [t.name, t.ids]), [["mon équipe DEVIS", ["codex"]], ["Relances", ["kimi"]]]);
  assert.equal(saveTeam(two, "  ", ["claude"]), two);
  assert.equal(saveTeam(two, "X", []), two);
});

test("pickerGroups : équipes, disponibles, à connecter ; recherche sans casse ni accents", () => {
  const c = (id: string, displayName: string, enabled: boolean): ConnectorInfo => ({ id, displayName, enabled } as ConnectorInfo);
  const all = [c("claude", "Claude", true), c("gemini", "Gemini", true), c("grok", "Grök", false)];
  const ok = (x: ConnectorInfo): boolean => x.enabled && x.id !== "gemini";
  const teams = [{ name: "Équipe devis", ids: ["claude"] }];
  const g = pickerGroups(all, ["claude"], teams, "", ok);
  assert.deepEqual(g.available.map((r) => [r.id, r.state, r.on]), [["claude", "prête", true]]);
  assert.deepEqual(g.toConnect.map((r) => [r.id, r.state]), [["gemini", "en pause"], ["grok", "à connecter"]]);
  assert.equal(g.teams.length, 1);
  const q = pickerGroups(all, [], teams, "grok", ok);
  assert.deepEqual([q.teams.length, q.available.length, q.toConnect.map((r) => r.id)], [0, 0, ["grok"]]);
  assert.equal(pickerGroups(all, [], teams, "equipe", ok).teams.length, 1);
});
