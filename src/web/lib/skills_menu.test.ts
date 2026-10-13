import assert from "node:assert/strict";
import { test } from "node:test";

import { detectSkillMenu, eligibleSkills, filterSkillSuggestions, insertSkillToken } from "./skills_menu.ts";

const skills = [
  { name: "deploy-vps", description: "Déployer", status: "active", user_invocable: true },
  { name: "archive-old", description: "x", status: "archived", user_invocable: true },
  { name: "brouillon", description: "x", status: "draft", user_invocable: true },
  { name: "cache", description: "x", status: "stale", user_invocable: true },
  { name: "always-only", description: "x", status: "active", user_invocable: false },
];

test("detectSkillMenu : `$` en début de mot ouvre le menu avec le terme, sinon rien", () => {
  assert.equal(detectSkillMenu("$"), "");
  assert.equal(detectSkillMenu("fais $dep"), "dep");
  assert.equal(detectSkillMenu("fais $DEP"), "dep");
  assert.equal(detectSkillMenu("ligne\n$rev-"), "rev-");
  assert.equal(detectSkillMenu("prix$"), null);
  assert.equal(detectSkillMenu("a$b"), null);
  assert.equal(detectSkillMenu("$deploy fini"), null);
  assert.equal(detectSkillMenu(""), null);
});

test("eligibleSkills : active ou stale et invocables, triées", () => {
  assert.deepEqual(eligibleSkills(skills).map((s) => s.name), ["cache", "deploy-vps"]);
  assert.deepEqual(eligibleSkills([]), []);
});

test("filterSkillSuggestions : préfixe insensible à la casse", () => {
  const eligible = eligibleSkills(skills);
  assert.deepEqual(filterSkillSuggestions(eligible, "").map((s) => s.name), ["cache", "deploy-vps"]);
  assert.deepEqual(filterSkillSuggestions(eligible, "DE").map((s) => s.name), ["deploy-vps"]);
  assert.deepEqual(filterSkillSuggestions(eligible, "zz"), []);
});

test("insertSkillToken remplace le `$terme` en cours par `$nom ` et place le curseur après", () => {
  assert.deepEqual(insertSkillToken("fais $dep", 9, "deploy-vps"), { text: "fais $deploy-vps ", cursor: 17 });
  assert.deepEqual(insertSkillToken("$ puis suite", 1, "cache"), { text: "$cache  puis suite", cursor: 7 });
  assert.deepEqual(insertSkillToken("sans dollar", 4, "cache"), { text: "sans$cache  dollar", cursor: 11 });
});
