// Spec 009 (addendum) — bibliothèque fournie : chaque skill embarquée passe le parseur et le
// scan, s'installe en draft, s'active, s'invoque par `$nom` et arrive dans le prompt réel ;
// l'installateur ne touche jamais un fichier de Bibi. Sans réseau.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { flattenPrompt } from "../connectors/prompt.ts";
import { getSetting, listAuditEvents, setSetting } from "../db.ts";
import { BUNDLED_SHA_PREFIX, installBundledSkills, listBundledSkills } from "./bundled.ts";
import { SKILLS_SETTING_KEYS, isSkillsBundledEnabled } from "./config.ts";
import { skillsRoot } from "./fs.ts";
import { withSkillsPrefix } from "./inject.ts";
import { runWithSkillInvocations } from "./invoke.ts";
import { rescanSkills } from "./scan.ts";
import { activateSkill, getSkill } from "./store.ts";
import { validateSkill } from "./validate.ts";

const GENERAL = ["grill-me", "grilling", "handoff", "teach", "to-questionnaire"];
const INGENIEUR = ["code-review", "diagnosing-bugs", "implement-spec", "pr", "tdd", "to-spec", "triage"];
const SOURCE_COMMIT = "49dd158d1076134a641b33efb035946536778336";

// Racine de données propre à ce fichier : le dossier skills partage sa base, pas ses fichiers
// (store.test compte les dossiers de data/skills au rescan).
const previousRoot = process.env.BOBY_DATA_ROOT;
const ownRoot = mkdtempSync(join(tmpdir(), "boby-bundled-"));

before(() => {
  process.env.BOBY_DATA_ROOT = ownRoot;
});

after(() => {
  process.env.BOBY_DATA_ROOT = previousRoot;
  rmSync(ownRoot, { recursive: true, force: true });
});

test("la bibliothèque fournie contient les 12 skills attendues, classées par pack", () => {
  const listed = listBundledSkills();
  assert.deepEqual(listed.filter((b) => b.pack === "general").map((b) => b.name), GENERAL);
  assert.deepEqual(listed.filter((b) => b.pack === "ingenieur").map((b) => b.name), INGENIEUR);
});

test("chaque skill passe le parseur et le scan, sans drapeau, avec sa provenance MIT en tête", () => {
  for (const b of listBundledSkills()) {
    const raw = readFileSync(b.file, "utf8");
    const r = validateSkill(raw, { dirName: b.name });
    assert.equal(r.ok, true, `${b.name} : ${r.ok ? "" : r.reason}`);
    if (!r.ok) continue;
    assert.equal(r.skill.flagged, false, `${b.name} signalée : ${r.skill.scanReasons.join(" ; ")}`);
    assert.equal(r.skill.alwaysApply, false, `${b.name} : invocation manuelle uniquement`);
    assert.equal(r.skill.userInvocable, true, b.name);
    assert.equal(r.skill.metadata.pack, b.pack, b.name);
    assert.equal(r.skill.metadata.source, "https://github.com/mattpocock/skills", b.name);
    assert.equal(r.skill.metadata.source_commit, SOURCE_COMMIT, b.name);
    assert.equal(r.skill.metadata.author, "Matt Pocock", b.name);
    assert.match(String(r.skill.metadata.license), /^MIT/, b.name);
    assert.equal(typeof r.skill.metadata.adaptation, "string", b.name);
    // Aucune référence résiduelle aux mécanismes propres à Claude Code.
    assert.doesNotMatch(r.skill.body, /Skill tool|outil Skill|setup-matt-pocock-skills/i, b.name);
  }
});

test("install + rescan : les 12 naissent draft (aucune invalid), puis s'activent, s'invoquent par $nom et arrivent dans le prompt", async () => {
  const stats = installBundledSkills();
  assert.ok(stats);
  assert.deepEqual([...stats.installed].sort(), [...GENERAL, ...INGENIEUR].sort());
  const scan = rescanSkills();
  assert.equal(scan.invalid, 0);
  for (const name of [...GENERAL, ...INGENIEUR]) {
    const s = getSkill(name);
    assert.equal(s?.status, "draft", name);
    assert.equal(activateSkill(name).ok, true, name);
  }

  setSetting(SKILLS_SETTING_KEYS.enabled, "true");
  try {
    for (const name of [...GENERAL, ...INGENIEUR]) {
      const body = getSkill(name)!.body;
      const system = await runWithSkillInvocations(`$${name} sujet de test`, async () =>
        withSkillsPrefix("CONSIGNE", { conversationId: "conv-bundled" }),
      );
      assert.ok(system.includes(`[skill:${name} v1 trigger:manual src:user]\n${body}`), `${name} absente du bloc injecté`);
      assert.ok(system.endsWith("---\n\nCONSIGNE"), name);
      const prompt = flattenPrompt({ system, history: [], prompt: `$${name} sujet de test` } as never);
      assert.ok(prompt.includes(`[Consigne]\n<skills source="boby"`), `${name} : le bloc arrive dans [Consigne]`);
      assert.equal(getSkill(name)!.invoke_count, 1, name);
    }
    const invoked = listAuditEvents(500).filter((e) => e.kind === "skill.invoked").length;
    assert.ok(invoked >= 12);
  } finally {
    setSetting(SKILLS_SETTING_KEYS.enabled, "false");
  }
});

test("installateur : idempotent, n'écrase jamais un fichier modifié, met à jour une copie intacte, ne réinstalle pas une skill retirée", () => {
  const lib = mkdtempSync(join(tmpdir(), "boby-lib-"));
  const write = (pack: string, name: string, body: string): void => {
    mkdirSync(join(lib, pack, name), { recursive: true });
    writeFileSync(join(lib, pack, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\n${body}\n`);
  };
  try {
    write("general", "inst-a", "v1");
    write("general", "inst-b", "v1");
    write("general", "inst-c", "v1");
    assert.deepEqual(installBundledSkills({ root: lib })?.installed, ["inst-a", "inst-b", "inst-c"]);
    assert.deepEqual(installBundledSkills({ root: lib })?.unchanged, ["inst-a", "inst-b", "inst-c"]);

    // a : copie intacte + version fournie changée ⇒ mise à jour.
    write("general", "inst-a", "v2");
    // b : Bibi a modifié son fichier ⇒ jamais écrasé.
    writeFileSync(join(skillsRoot(), "inst-b", "SKILL.md"), "---\nname: inst-b\ndescription: d\n---\nà moi\n");
    write("general", "inst-b", "v2");
    // c : Bibi a retiré le dossier ⇒ pas réinstallée.
    rmSync(join(skillsRoot(), "inst-c"), { recursive: true });

    const third = installBundledSkills({ root: lib });
    assert.deepEqual(third?.updated, ["inst-a"]);
    assert.deepEqual(third?.kept, ["inst-b", "inst-c"]);
    assert.match(readFileSync(join(skillsRoot(), "inst-a", "SKILL.md"), "utf8"), /v2/);
    assert.match(readFileSync(join(skillsRoot(), "inst-b", "SKILL.md"), "utf8"), /à moi/);
    assert.notEqual(getSetting(`${BUNDLED_SHA_PREFIX}inst-a`), null);
    assert.ok(listAuditEvents(500).some((e) => e.kind === "skills.bundled_installed"));
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

test("installateur : un nom déjà pris par un fichier de Bibi n'est pas écrasé", () => {
  const lib = mkdtempSync(join(tmpdir(), "boby-lib-"));
  try {
    mkdirSync(join(skillsRoot(), "inst-mine"), { recursive: true });
    writeFileSync(join(skillsRoot(), "inst-mine", "SKILL.md"), "---\nname: inst-mine\ndescription: d\n---\nperso\n");
    mkdirSync(join(lib, "general", "inst-mine"), { recursive: true });
    writeFileSync(join(lib, "general", "inst-mine", "SKILL.md"), "---\nname: inst-mine\ndescription: d\n---\nfournie\n");
    assert.deepEqual(installBundledSkills({ root: lib })?.kept, ["inst-mine"]);
    assert.match(readFileSync(join(skillsRoot(), "inst-mine", "SKILL.md"), "utf8"), /perso/);
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

test("gate skills.bundled.enabled OFF ⇒ rien n'est copié ; BOBY_SKILLS_BUNDLED prime sur la base", () => {
  setSetting(SKILLS_SETTING_KEYS.bundled, "false");
  try {
    assert.equal(installBundledSkills(), null);
    process.env.BOBY_SKILLS_BUNDLED = "1";
    assert.equal(isSkillsBundledEnabled(), true);
    setSetting(SKILLS_SETTING_KEYS.bundled, "true");
    process.env.BOBY_SKILLS_BUNDLED = "0";
    assert.equal(isSkillsBundledEnabled(), false);
  } finally {
    delete process.env.BOBY_SKILLS_BUNDLED;
    setSetting(SKILLS_SETTING_KEYS.bundled, "true");
  }
});
