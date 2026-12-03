// Le conducteur : mène seul une mission courte (plan, construction, contrôles, relecture, corrections).
// Il ne parle au reste de Boby que par MissionDeps.
import { budgetRefusal } from "../billing/budget.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { controler as controlerReel } from "./controles.ts";
import { ROLE_BUILD, ROLE_FIX, ROLE_PLAN, ROLE_REVIEW, ROLE_REVIEW_ALONE, buildPrompt, changePrompt, emptyPrompt, fixPrompt, planPrompt, reviewPrompt, resumePrompt } from "./roles.ts";
import { saveMission } from "./store.ts";
import type { BuildTurnResult, Mission, MissionCriterion, MissionDeps, MissionFinding, MissionPlan, MissionState, MissionSummary3 } from "./types.ts";
import { applyVerdict, parsePlan, parseVerdict, weakCriteria, type ParsedPlan } from "./verdict.ts";

export const ESTIMATE = "environ 4 à 8 appels à votre abonnement";
const GRACE_MS = 2000; // après Stop, on laisse l'IA finir de garder le projet avant de le remettre
const REVIEW_BYTES = 80 * 1024;
const GENERIC = ["La page s'ouvre et affiche du contenu", "Les liens mènent quelque part", "Les images s'affichent", "S'il y a un formulaire, il a un bouton d'envoi"];

export interface RunContext { m: Mission; deps: MissionDeps; signal: AbortSignal; controler: typeof controlerReel }

/** Une version du projet avec ce que les contrôles et la relecture en ont dit. */
interface Version { files: Map<string, Buffer>; criteria: MissionCriterion[]; findings: MissionFinding[]; problems: string[]; unreadable: boolean }
interface Run extends RunContext { best: Version | null; last: Version | null; empty: number; fixed: string[]; limit: string | null }

/** Arrêt qui n'est pas une panne du conducteur : la phrase est montrée telle quelle. */
class Halt extends Error {
  readonly state: "stopped" | "failed";
  constructor(state: "stopped" | "failed", message: string) { super(message); this.state = state; }
}

const MSG_STOP = "Arrêté à votre demande. Votre projet est gardé tel quel.";
const MSG_PAUSE = "L'IA est en pause pour le moment. Votre projet est gardé ; écrivez « continue » pour reprendre.";
const court = (s: string, n = 110): string => (s.replace(/\s+/g, " ").trim().length > n ? `${s.replace(/\s+/g, " ").trim().slice(0, n - 1)}…` : s.replace(/\s+/g, " ").trim());
const tenus = (c: MissionCriterion[]): number => c.filter((x) => x.status === "tenu").length;

export function newRun(ctx: RunContext): Run { return { ...ctx, best: null, last: null, empty: 0, fixed: [], limit: null }; }

/** Met à jour la mission, la garde en base et la diffuse. */
export function sync(r: RunContext, patch: Partial<Mission>): void {
  Object.assign(r.m, patch, { updatedAt: r.deps.now().toISOString() });
  saveMission(r.m);
  try { r.deps.publish(structuredClone(r.m)); } catch { /* l'affichage ne doit pas arrêter le travail */ }
}

function guard(r: Run): void {
  if (r.signal.aborted) throw new Halt("stopped", MSG_STOP);
  if (isAutonomyHalted()) throw new Halt("stopped", "Boby est en pause générale. Votre projet est gardé ; écrivez « continue » pour reprendre.");
  if (budgetRefusal()) throw new Halt("stopped", "Le plafond de dépense du jour est atteint. Votre projet est gardé ; écrivez « continue » pour reprendre quand vous voulez.");
}

/** Un appel IA compté, interrompu par Stop même si l'IA n'écoute pas le signal. */
async function call<T extends { status: BuildTurnResult["status"] }>(r: Run, f: () => Promise<T>): Promise<T> {
  guard(r);
  sync(r, { calls: r.m.calls + 1 });
  const p = f();
  const res = await new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { void Promise.race([p.catch(() => {}), new Promise((ok) => setTimeout(ok, GRACE_MS))]).then(() => reject(new Halt("stopped", MSG_STOP))); };
    r.signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => r.signal.removeEventListener("abort", onAbort));
  });
  if (res.status === "aborted") throw new Halt("stopped", MSG_STOP);
  if (res.status === "cooldown") throw new Halt("stopped", MSG_PAUSE);
  return res;
}

const ask = (r: Run, connectorId: string, system: string, prompt: string) => call(r, () => r.deps.askText({ connectorId, prompt, system, signal: r.signal }));

// --- 1. Plan --------------------------------------------------------------------------------------------

async function askPlan(r: Run, why: string | null): Promise<ParsedPlan | null> {
  const res = await ask(r, r.m.builder.id, ROLE_PLAN, planPrompt(r.m.request, why));
  return res.status === "done" ? parsePlan(res.text) : null;
}

export async function makePlan(r: Run): Promise<void> {
  sync(r, { state: "planning", step: 1, live: "Je prépare le plan" });
  let p = await askPlan(r, null);
  let why = p ? weakCriteria(p.criteria) : "ta réponse n'était pas lisible : un seul bloc ```json comme demandé";
  if (why) { p = (await askPlan(r, why)) ?? p; why = p ? weakCriteria(p.criteria) : why; }
  // Jamais de blocage : si les critères restent flous, on prend une liste générique vérifiable.
  const texts = !p || why ? GENERIC : p.criteria;
  const plan: MissionPlan = { goal: p?.goal || r.m.request, choices: p?.choices ?? [], criteria: texts.map((text, i) => ({ id: `c${i + 1}`, text, status: "non_teste" as const })) };
  const question = p?.question ? (p.defaut ? `${p.question} (en attendant, j'ai pris : ${p.defaut})` : p.question) : null;
  sync(r, { plan, title: p?.title || court(r.m.request, 50), question });
}

// --- 2. Construction ------------------------------------------------------------------------------------

/** Un tour de l'IA constructrice. Renvoie false si le tour n'a produit aucun fichier. */
async function build(r: Run, prompt: string, system: string, fix: boolean, live: string): Promise<boolean> {
  sync(r, { ...(fix ? { state: "fixing" as const, step: 4 as const } : { state: "building" as const, step: 2 as const }), live, turns: { ...r.m.turns, used: r.m.turns.used + 1 } });
  const res = await call(r, () => r.deps.buildTurn({ connectorId: r.m.builder.id, prompt, system, signal: r.signal }));
  const vide = !res.projectChanged && res.files === 0;
  r.empty = vide ? r.empty + 1 : 0;
  return !vide;
}

// --- 3. Contrôles et relecture -------------------------------------------------------------------------

const boutonsDe = (plan: MissionPlan): string[] => plan.criteria.flatMap((c) => [...c.text.matchAll(/[«"]([^»"]{1,40})[»"]/g)].map((x) => x[1]!.trim()));

/** Fichiers texte du projet, 80 Ko au plus, avec leur chemin. */
function texteDuProjet(files: ReadonlyMap<string, Buffer>): string {
  let out = "";
  for (const [path, data] of files) {
    if (!/\.(html?|css|js|mjs|json|svg|md)$/i.test(path)) continue;
    const part = `=== ${path} ===\n${data.toString("utf8")}\n`;
    if (out.length + part.length > REVIEW_BYTES) { out += part.slice(0, Math.max(0, REVIEW_BYTES - out.length)); break; }
    out += part;
  }
  return out;
}

async function review(r: Run, files: ReadonlyMap<string, Buffer>): Promise<{ criteria: MissionCriterion[]; problems: string[]; unreadable: boolean }> {
  const plan = r.m.plan!;
  const reviewer = r.m.reviewer ?? r.m.builder;
  sync(r, { live: `${reviewer.name} relit le travail` });
  const prompt = reviewPrompt(plan, texteDuProjet(files));
  for (let essai = 0; essai < 2; essai++) {
    const res = await ask(r, reviewer.id, r.m.reviewer ? ROLE_REVIEW : ROLE_REVIEW_ALONE, prompt);
    const v = res.status === "done" ? parseVerdict(res.text) : null;
    if (v) return { criteria: applyVerdict(plan.criteria, v, "La relecture ne l'a pas vérifié."), problems: v.problems, unreadable: false };
  }
  return { criteria: applyVerdict(plan.criteria, null, "La relecture n'a pas pu être lue."), problems: [], unreadable: true };
}

async function evaluate(r: Run): Promise<Version> {
  sync(r, { state: "reviewing", step: 3, live: "Je vérifie les liens, les images et les boutons" });
  const files = new Map(r.deps.readProject(r.m.conversationId));
  const findings = r.controler(files, { boutons: boutonsDe(r.m.plan!) });
  sync(r, { findings, hasPreview: [...files.keys()].some((p) => /\.html?$/i.test(p)) });
  const rev = await review(r, files);
  sync(r, { plan: { ...r.m.plan!, criteria: rev.criteria } });
  return { files, findings, ...rev };
}

const parfait = (v: Version): boolean => v.findings.length === 0 && v.criteria.every((c) => c.status === "tenu");
/** Plus de critères tenus, puis moins de constats. */
const meilleure = (a: Version, b: Version): boolean => tenus(a.criteria) > tenus(b.criteria) || (tenus(a.criteria) === tenus(b.criteria) && a.findings.length < b.findings.length);

/** Jusqu'à 3 problèmes : les constats d'abord, puis les critères non tenus, puis ce que le relecteur ajoute. */
function problemesA(v: Version): string[] {
  const nonTenus = v.criteria.filter((c) => c.status === "non_tenu").map((c) => `Critère non tenu : ${c.text}${c.note ? ` (${c.note})` : ""}`);
  return [...v.findings.map((f) => f.message), ...nonTenus, ...v.problems].slice(0, 3);
}

// --- La boucle -------------------------------------------------------------------------------------------

/** Construit, contrôle, fait relire, corrige. S'arrête sur « tout tenu », un plafond, ou l'absence de progrès. */
export async function conduct(r: Run, firstPrompt: string, firstLive: string, maxFixes: number): Promise<void> {
  let prompt = firstPrompt; let live = firstLive; let fix = false; let fixes = 0; let sansProgres = 0;
  for (;;) {
    const produit = await build(r, prompt, fix ? ROLE_FIX : ROLE_BUILD, fix, live);
    if (!produit) {
      if (r.empty >= 2 || r.m.turns.used >= r.m.turns.max) throw new Halt("failed", "Je n'ai pas réussi à construire quoi que ce soit : l'IA n'a produit aucun fichier. Vous pouvez reformuler votre demande ou réessayer plus tard.");
      prompt = emptyPrompt; live = "Je recommence la construction"; fix = false;
      continue;
    }
    const v = await evaluate(r);
    r.last = v;
    if (!r.best) r.best = v;
    else if (meilleure(v, r.best)) { r.best = v; sansProgres = 0; } else sansProgres++;
    if (parfait(v)) return;
    const problemes = problemesA(v);
    if (sansProgres >= 2) { r.limit = "mes corrections n'amélioraient plus rien"; return; }
    if (fixes >= maxFixes) { r.limit = "j'ai fait le nombre de corrections prévu"; return; }
    if (r.m.turns.used >= r.m.turns.max) { r.limit = "j'ai atteint le nombre de tours prévu"; return; }
    if (problemes.length === 0) return; // rien de précis à corriger (relecture illisible, par exemple)
    fixes++; fix = true;
    r.fixed.push(...problemes.map((p) => court(p.replace(/^Critère non tenu : /, ""), 90)));
    prompt = fixPrompt(r.m.plan!, problemes); live = `Je corrige : ${court(problemes[0]!, 80)}`;
  }
}

// --- Fin -------------------------------------------------------------------------------------------------

/** Remet la meilleure version si le projet gardé n'est pas elle. */
function keepBest(r: Run): void {
  if (r.best && r.last !== r.best) { try { r.deps.writeProject(r.m.conversationId, r.best.files); r.last = r.best; } catch { /* le projet reste tel quel */ } }
}

function summarize(r: Run, b: Version): MissionSummary3 {
  const alone = r.m.reviewer === null;
  const pasTenus = b.criteria.filter((c) => c.status !== "tenu");
  const reste = [
    ...pasTenus.map((c) => `« ${c.text} » (${c.status === "non_teste" ? "pas testé" : "pas tenu"})`),
    ...b.findings.map((f) => f.message),
  ];
  const fin = [
    reste.length ? `Je n'ai pas pu tout vérifier ou tenir : ${reste.join(" ; ")}.` : "Tout ce qui était prévu est tenu d'après mes contrôles et la relecture ; je n'ai pas ouvert la page dans un vrai navigateur.",
    r.limit ? `Je me suis arrêté parce que ${r.limit}.` : "",
    b.unreadable ? "La relecture n'a pas répondu de façon lisible." : "",
    r.m.question ? `Question restée ouverte : ${r.m.question}` : "",
  ].filter(Boolean).join(" ");
  return {
    done: `J'ai construit « ${r.m.title} » : ${r.m.plan!.goal}${/[.!?]$/.test(r.m.plan!.goal) ? "" : "."}${alone ? " Aucune autre IA n'était disponible : j'ai relu moi-même, en cherchant les défauts." : ` ${r.m.reviewer!.name} a relu le travail.`}`,
    fixed: r.fixed.length ? `La relecture m'a fait corriger : ${r.fixed.slice(0, 3).join(" ; ")}.` : "Rien à corriger.",
    untested: fin,
  };
}

export function finishReady(r: Run): void {
  keepBest(r);
  const b = r.best!;
  const files = r.deps.readProject(r.m.conversationId);
  sync(r, {
    state: "ready", step: 3, live: "C'est prêt", findings: b.findings, plan: { ...r.m.plan!, criteria: b.criteria },
    hasPreview: [...files.keys()].some((p) => /\.html?$/i.test(p)), summary: summarize(r, b), error: null, finishedAt: r.deps.now().toISOString(),
  });
}

function finishHalted(r: Run, state: MissionState, error: string): void {
  keepBest(r);
  sync(r, { state, live: state === "failed" ? "Je n'ai pas pu terminer" : "Arrêté", error, finishedAt: r.deps.now().toISOString() });
}

/** Mène un cycle complet ; ne rejette jamais : toute erreur devient un état final avec une phrase humaine. */
export async function runCycle(r: Run, start: () => Promise<{ prompt: string; live: string }>, maxFixes: number): Promise<Mission> {
  try {
    const { prompt, live } = await start();
    await conduct(r, prompt, live, maxFixes);
    finishReady(r);
  } catch (e) {
    if (e instanceof Halt) finishHalted(r, e.state, e.message);
    else finishHalted(r, "failed", "Quelque chose s'est mal passé de mon côté. Votre projet est gardé tel quel ; écrivez « continue » pour réessayer.");
  }
  return structuredClone(r.m);
}

export const firstBuild = async (r: Run): Promise<{ prompt: string; live: string }> => {
  await makePlan(r);
  return { prompt: buildPrompt(r.m.request, r.m.plan!), live: "Je construis la première version" };
};

/** Reprise ou changement : refait le plan s'il manque, puis une construction ciblée. */
export const changeBuild = (r: Run, texte: string, reprise: boolean) => async (): Promise<{ prompt: string; live: string }> => {
  if (!r.m.plan) await makePlan(r);
  const plan = r.m.plan!;
  return reprise ? { prompt: resumePrompt(r.m.request, plan), live: "Je reprends la construction" } : { prompt: changePrompt(plan, texte), live: "Je fais le changement demandé" };
};
