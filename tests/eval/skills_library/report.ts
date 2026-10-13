#!/usr/bin/env node
// Synthèse de plusieurs runs : rejuge les réponses BRUTES sauvegardées avec les critères
// actuels de scenarios.ts (aucun appel modèle) et agrège « réussi / runs » par condition.
//
//   node tests/eval/skills_library/report.ts <dossier-run> [<dossier-run>…] [--out SYNTHESE.md]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { SCENARIOS } from "./scenarios.ts";

const { values, positionals } = parseArgs({ options: { out: { type: "string" } }, allowPositionals: true });
if (positionals.length === 0) throw new Error("au moins un dossier de run attendu");

type Condition = "avec" | "sans";
const conditions: Condition[] = ["avec", "sans"];

function judge(dir: string, skill: string, c: Condition): boolean | null {
  const file = join(dir, `${skill}.${c}.reponse.md`);
  if (!existsSync(file)) return null;
  return SCENARIOS.find((s) => s.skill === skill)!.judge(readFileSync(file, "utf8")).pass;
}

const runs = positionals.map((dir) => ({ name: basename(dir), dir }));
const header = ["Skill", "Pack", ...runs.flatMap((r) => [`${r.name} avec`, `${r.name} sans`]), "Avec (total)", "Sans (total)"];
const rows = SCENARIOS.map((s) => {
  const cells: string[] = [];
  const totals: Record<Condition, { ok: number; n: number }> = { avec: { ok: 0, n: 0 }, sans: { ok: 0, n: 0 } };
  for (const r of runs) {
    for (const c of conditions) {
      const v = judge(r.dir, s.skill, c);
      cells.push(v === null ? "—" : v ? "réussi" : "échec");
      if (v !== null) {
        totals[c].n++;
        if (v) totals[c].ok++;
      }
    }
  }
  return `| \`${s.skill}\` | ${s.pack} | ${cells.join(" | ")} | ${totals.avec.ok}/${totals.avec.n} | ${totals.sans.ok}/${totals.sans.n} |`;
});

const md = [
  "| " + header.join(" | ") + " |",
  "|" + header.map(() => "---").join("|") + "|",
  ...rows,
].join("\n");
if (values.out) writeFileSync(values.out, md + "\n");
process.stdout.write(md + "\n");
