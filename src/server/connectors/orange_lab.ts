import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { AskRequest } from "./types.ts";

const RECENT_USER_TURNS = 8;
const ORANGE_LAB_PATH = fileURLToPath(
  new URL("../../../.agents/skills/orange-lab/SKILL.md", import.meta.url),
);
const NANO_BOBY_PATH = fileURLToPath(
  new URL("../../../.agents/skills/orange-lab/references/nano-boby.md", import.meta.url),
);

const ORANGE_NAME = /\borange[\s_-]*lab\b/iu;
const ORANGE_OPT_OUT =
  /(?:\b(?:désactiv(?:e|er|ez)|n['’]activ(?:e|er|ez)\s+pas|ne\s+pas\s+activ(?:e|er|ez)|n['’]utilis(?:e|er|ez)\s+pas|ne\s+pas\s+utilis(?:e|er|ez)|sans)\s+(?:le\s+skill\s+)?orange[\s_-]*lab\b|\bpas\s+(?:pour\s+)?(?:le\s+skill\s+)?orange[\s_-]*lab\b|\borange[\s_-]*lab\b[\s\S]{0,20}\b(?:désactivé|off)\b)/iu;
const NANO_BOBY_NAME = /\bnano[\s_-]*boby\b/iu;
const NANO_BOBY_OPT_OUT =
  /(?:\b(?:pas\s+pour|sans)\s+(?:la\s+configuration\s+)?nano[\s_-]*boby\b|\bn['’]utilis(?:e|er|ez)\s+pas[\s\S]{0,60}\bnano[\s_-]*boby\b|\bne\s+pas\s+utilis(?:e|er|ez)[\s\S]{0,60}\bnano[\s_-]*boby\b|\bdésactiv(?:e|er|ez)[\s\S]{0,40}\bnano[\s_-]*boby\b)/iu;

const ORANGE_INTENTS: readonly RegExp[] = [
  /\binvent(?:e|er|ez)\b[\s\S]{0,100}\b(?:méthode|architecture|algorithme)\b/iu,
  /\b(?:con(?:çois|cevoir|cevez)|cré(?:e|er|ez))\b(?=[\s\S]{0,160}\b(?:méthode|architecture|algorithme)\b)(?=[\s\S]{0,160}(?:\binédit(?:e|es|s)?\b|\bnovel\b|\bfrontier\b|frontière|état de l['’]art|state[- ]of[- ]the[- ]art|\bsota\b))/iu,
  /\b(?:dépass(?:e|er|ez)|surpass(?:e|er|ez)|battre)\b[\s\S]{0,100}(?:état de l['’]art|\bstate[- ]of[- ]the[- ]art\b|\bsota\b)/iu,
  /\b(?:analy(?:se|ser|sez)|expliqu(?:e|er|ez))\b[\s\S]{0,80}\b(?:anomalie|contradiction)\b[\s\S]{0,80}(?:expérimentale?|\brésultat\b|\bbenchmark\b|\bloss\b|\bgreedy\b|\bpass@\d+\b)/iu,
  /\b(?:construis|construire|crée|créer)\b[\s\S]{0,80}\b(?:laboratoire|lab)\b[\s\S]{0,80}\b(?:autonome|recherche frontière|frontier research)\b/iu,
  /\b(?:combin(?:e|er|ez)|crois(?:e|er|ez)|compos(?:e|er|ez))\b[\s\S]{0,80}\b(?:méthodes?|mécanismes?|solutions?)\b[\s\S]{0,80}\b(?:nouveau|nouvelle|inédit|novel)\b/iu,
  /\b(?:solution|méthode)\b[\s\S]{0,80}\b(?:personne n['’]a|n['’]existe pas encore|jamais construite?|nobody has built)\b/iu,
  /\b(?:amélior(?:e|er|ez)|débloqu(?:e|er|ez))\b[\s\S]{0,100}\b(?:après|malgré)\b[\s\S]{0,60}\b(?:plusieurs|échecs répétés|failed attempts)\b/iu,
  /\b(?:compétition|débat)\b[\s\S]{0,80}\b(?:ia|agents?)\b[\s\S]{0,50}\b(?:chercheu(?:r|se)s?|research)\b/iu,
  /\b(?:invent|design|create)\b[\s\S]{0,100}\b(?:method|architecture|algorithm)\b[\s\S]{0,80}\b(?:novel|state[- ]of[- ]the[- ]art|frontier)\b/iu,
  /\b(?:experimental anomaly|unexplained result|frontier research lab)\b/iu,
];

let cachedCore: string | undefined;
let cachedNano: string | undefined;

function readInstruction(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function withoutFrontmatter(markdown: string): string {
  if (!markdown.startsWith("---\n")) return markdown;
  const end = markdown.indexOf("\n---\n", 4);
  return end === -1 ? markdown : markdown.slice(end + 5).trim();
}

function recentUserMessages(req: AskRequest): string[] {
  const history = req.history
    .filter((turn) => turn.role === "user")
    .slice(-RECENT_USER_TURNS)
    .map((turn) => turn.content);
  return [...history, req.prompt];
}

function recentUserText(req: AskRequest): string {
  return recentUserMessages(req).join("\n");
}

function latestOrangePreference(req: AskRequest): boolean | undefined {
  const messages = recentUserMessages(req);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (!ORANGE_NAME.test(message)) continue;
    return !ORANGE_OPT_OUT.test(message);
  }
  return undefined;
}

function isNanoBobyContext(req: AskRequest): boolean {
  const messages = recentUserMessages(req);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (!NANO_BOBY_NAME.test(message)) continue;
    return !NANO_BOBY_OPT_OUT.test(message);
  }
  const system = req.system ?? "";
  return NANO_BOBY_NAME.test(system) && !NANO_BOBY_OPT_OUT.test(system);
}

export function shouldActivateOrangeLab(req: AskRequest): boolean {
  const preference = latestOrangePreference(req);
  if (preference !== undefined) return preference;
  const text = recentUserText(req);
  return ORANGE_INTENTS.some((intent) => intent.test(text));
}

export function buildOrangeLabSection(req: AskRequest): string {
  if (!shouldActivateOrangeLab(req)) return "";

  cachedCore ??= withoutFrontmatter(readInstruction(ORANGE_LAB_PATH));
  if (!cachedCore) return "";

  const sections = [`[Skill actif — ORANGE LAB]\n${cachedCore}`];
  if (isNanoBobyContext(req)) {
    cachedNano ??= readInstruction(NANO_BOBY_PATH);
    if (cachedNano) {
      sections.push(`[Référence conditionnelle — NANO-BOBY]\n${cachedNano}`);
    }
  }
  return sections.join("\n\n");
}
