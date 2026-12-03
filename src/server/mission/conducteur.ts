// Le conducteur : mène seul une mission courte (plan, construction, contrôles, relecture, corrections).
// Il ne parle au reste de Boby que par MissionDeps.
import { budgetRefusal } from "../billing/budget.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { controler as controlerReel } from "./controles.ts";
import { ROLE_BUILD, ROLE_FIX, ROLE_PLAN, ROLE_REVIEW, ROLE_REVIEW_ALONE, buildPrompt, changePrompt, emptyPrompt, fixPrompt, planPrompt, reviewPrompt, resumePrompt } from "./roles.ts";
import { empreinteDe, empreinteGardee, gardeEmpreinte, saveMission } from "./store.ts";
import { MISSION_ESTIMATE, type BuildTurnResult, type Mission, type MissionCriterion, type MissionDeps, type MissionFinding, type MissionPlan, type MissionState, type MissionSummary3 } from "./types.ts";
import { applyVerdict, isVague, parsePlan, parseVerdict, weakCriteria, type ParsedPlan } from "./verdict.ts";

// Plancher : plan, construction, relecture. Plafond (testé) : 2 plans, 4 tours de construction, 3 relectures lues deux fois.
export const ESTIMATE = MISSION_ESTIMATE;
const GRACE_MS = 2000; // après Stop, on attend la fin réelle du tour (le projet y est gardé) ; au-delà, on ne touche plus au projet
const REVIEW_BYTES = 80 * 1024;
const GENERIC = ["La page s'ouvre et affiche du contenu", "Les liens mènent quelque part", "Les images s'affichent", "S'il y a un formulaire, il a un bouton d'envoi"];

export interface RunContext { m: Mission; deps: MissionDeps; signal: AbortSignal; controler: typeof controlerReel }

/** Une version du projet avec ce que les contrôles et la relecture en ont dit. */
interface Version { files: Map<string, Buffer>; criteria: MissionCriterion[]; findings: MissionFinding[]; problems: string[]; unreadable: boolean; seul: boolean; erreur: boolean; fixed: string[]; nonRelue?: boolean }
/** dirty : le projet gardé a pu changer depuis la dernière version évaluée ; reprise : la mission reprend un travail interrompu ; modif : la mission modifie un projet livré ; avant : le projet livré avant ce changement ; autreHS : l'autre IA a répondu en erreur (on ne la rappelle plus). */
interface Run extends RunContext { best: Version | null; last: Version | null; avant: Version | null; empty: number; fixed: string[]; limit: string | null; dirty: boolean; modif: boolean; reprise: boolean; autreHS: boolean }

/** Arrêt qui n'est pas une panne du conducteur : la phrase est montrée telle quelle. */
class Halt extends Error {
  readonly state: "stopped" | "failed";
  /** Vrai quand c'est l'IA qui est en pause (quota), pas un arrêt voulu. */
  readonly pause: boolean;
  /** Vrai quand un tour de construction n'a pas fini de s'arrêter : il peut encore écrire le projet, on n'y touche donc pas. */
  readonly lache: boolean;
  constructor(state: "stopped" | "failed", message: string, pause = false, lache = false) { super(message); this.state = state; this.pause = pause; this.lache = lache; }
}

const MSG_STOP = "Arrêté à votre demande. Votre projet est gardé tel quel.";
const MSG_LACHE = "Arrêté à votre demande, mais l'IA n'avait pas fini de s'arrêter : je n'ai pas remis la meilleure version, et le projet peut encore bouger un instant. Dès qu'elle aura fini, écrivez « continue » pour reprendre.";
const MSG_ECHEC = "Quelque chose s'est mal passé de mon côté. Votre projet est gardé tel quel ; écrivez « continue » pour réessayer.";
const MSG_PAUSE = "L'IA est en pause pour le moment. Votre projet est gardé ; écrivez « continue » pour reprendre.";
/** Texte sur une ligne, coupé sur un mot (jamais en plein mot) avec « … ». */
export function court(s: string, n = 110): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  return `${(t[n] === " " ? t.slice(0, n) : t.slice(0, n).replace(/\s+\S*$/, "")).replace(/[\s.,;:]+$/, "")}…`;
}
/** Mots de code : un point qui en contient n'est pas recopié tel quel à l'utilisateur. */
// Sensible à la casse et au point suivi d'un nom (« Boby. » ou « document. » en fin de phrase restent lisibles) ; un nom de fichier se lit.
const TECHNIQUE = /\bboby\.\w|localStorage|sessionStorage|querySelector|getElementBy|addEventListener|\bwindow\.\w|\bdocument\.\w|JSON|json|[{}<>=;]|\w\(\)|\b(?:callbacks?|DOM|async|await|Promise|undefined|null)\b/;
/** Un critère « Changement demandé : « … » » ou « Réponse donnée : « … » » : le texte de l'utilisateur et la façon de le nommer. */
const CHOIX_PRIS = "choix pris en attendant votre réponse à : ";
const DEMANDE = /^(Changement demandé|Réponse donnée) : « ([\s\S]*?) »(?: \(([\s\S]*)\))?$/;
const nommer = (genre: string, texte: string): string => (genre === "Réponse donnée" ? `votre réponse (${texte})` : `le changement demandé (${texte})`);
/** Un point à montrer : sans préfixe interne ni guillemets imbriqués, coupé sur un mot ; null s'il est trop technique. */
function point(p: string, n: number): string | null {
  const t = p.replace(/^Critère non tenu : /, "").replace(/\s+/g, " ").trim();
  const d = DEMANDE.exec(t);
  if (d) return TECHNIQUE.test(d[2]!) ? null : nommer(d[1]!, court(d[2]!, n));
  if (!t || TECHNIQUE.test(t)) return null;
  return court(t, n);
}
/** Un critère pour la ligne « pas pu tester » : sans préfixe interne, entre guillemets sauf pour un changement demandé. */
function libelle(texte: string, n: number): string {
  const d = DEMANDE.exec(texte.replace(/\s+/g, " ").trim());
  return d ? nommer(d[1]!, court(d[2]!, n)) : `« ${court(texte, n)} »`;
}
const pluriel = (n: number, mot: string): string => `${n} ${mot}${n > 1 ? "s" : ""}`;
const phraseCorrection = (problemes: string[]): string => { const p = point(problemes[0]!, 60); return p ? `Je corrige : ${p}` : `Je corrige ce que la relecture a trouvé (${pluriel(problemes.length, "point")})`; };
/** Deux points courts au plus, puis « et N autres ». */
function bilanCorriges(fixed: string[]): string {
  const vus = fixed.map((p) => point(p, 60)).filter((p): p is string => p !== null).slice(0, 2);
  const reste = fixed.length - vus.length;
  return vus.length ? `La relecture m'a fait corriger : ${vus.join(" ; ")}${reste ? ` et ${reste} autre${reste > 1 ? "s" : ""}` : ""}.` : `La relecture m'a fait corriger ${pluriel(fixed.length, "point")}.`;
}
const tenus = (c: MissionCriterion[]): number => c.filter((x) => x.status === "tenu").length;

export function newRun(ctx: RunContext): Run { return { ...ctx, best: null, last: null, avant: null, empty: 0, fixed: [], limit: null, dirty: false, modif: false, reprise: false, autreHS: false }; }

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

const laches = new Map<string, Promise<void>>();
const lacher = (conversationId: string, tour: Promise<unknown>): void => {
  const fin = tour.then(() => {}, () => {}).finally(() => { if (laches.get(conversationId) === fin) laches.delete(conversationId); });
  laches.set(conversationId, fin);
};
/** Résolu quand le tour lâché de cette discussion a vraiment fini : tant qu'il peut écrire, aucun autre tour ne doit démarrer. */
// Sans plafond : Stop tue l'IA et son groupe de processus (connectors/process.ts), le tour finit alors ; s'il ne finit pas, quelque chose écrit peut-être encore.
export async function attendreTourLache(conversationId: string): Promise<void> {
  await laches.get(conversationId);
}

/** Un appel IA compté, interrompu par Stop même si l'IA n'écoute pas le signal. `ecrit` : l'appel écrit le projet (tour de construction). */
async function call<T extends { status: BuildTurnResult["status"] }>(r: Run, f: () => Promise<T>, ecrit = false): Promise<T> {
  guard(r);
  sync(r, { calls: r.m.calls + 1 });
  const p = f();
  let fini = false;
  p.then(() => { fini = true; }, () => { fini = true; });
  const res = await new Promise<T>((resolve, reject) => {
    // Stop : on attend la vraie fin du tour (jusqu'au plafond) avant de rendre la main ; passé le plafond, un tour qui écrit est « lâché ».
    const onAbort = (): void => { void Promise.race([p.catch(() => {}), new Promise((ok) => setTimeout(ok, GRACE_MS))]).then(() => { const lache = ecrit && !fini; if (lache) lacher(r.m.conversationId, p); reject(new Halt("stopped", lache ? MSG_LACHE : MSG_STOP, false, lache)); }); };
    r.signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => r.signal.removeEventListener("abort", onAbort));
  });
  if (res.status === "aborted") throw new Halt("stopped", MSG_STOP);
  if (res.status === "cooldown") throw new Halt("stopped", MSG_PAUSE, true);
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
  const why = p ? weakCriteria(p.criteria) : "ta réponse n'était pas lisible : un seul bloc ```json comme demandé";
  if (why) p = (await askPlan(r, why)) ?? p;
  // Jamais de blocage : on retire seulement les critères flous, puis on complète avec des critères génériques jusqu'à 4.
  const bons = p ? p.criteria.filter((c) => !isVague(c)) : [];
  const texts = [...bons, ...GENERIC].slice(0, Math.max(4, bons.length));
  // Le choix pris en attendant la réponse est un choix fait : la constructrice l'applique (il n'était montré que dans la question).
  const pris = p?.defaut && !p.choices.includes(p.defaut) ? [`${p.defaut} ${p.question ? `(${CHOIX_PRIS}${p.question})` : "(choix pris à votre place)"}`] : [];
  const plan: MissionPlan = { goal: p?.goal || r.m.request, choices: [...(p?.choices ?? []), ...pris], criteria: texts.map((text, i) => ({ id: `c${i + 1}`, text, status: "non_teste" as const })) };
  const question = p?.question ? (p.defaut ? `${p.question} (en attendant, j'ai pris : ${p.defaut})` : p.question) : null;
  sync(r, { plan, title: p?.title || court(r.m.request, 50), question });
}

// --- 2. Construction ------------------------------------------------------------------------------------

/** Un tour de l'IA constructrice. Renvoie false si le tour n'a produit aucun fichier. */
async function build(r: Run, prompt: string, system: string, fix: boolean, live: string): Promise<boolean> {
  r.dirty = true;
  sync(r, { ...(fix ? { state: "fixing" as const, step: 4 as const } : { state: "building" as const, step: 2 as const }), live, turns: { ...r.m.turns, used: r.m.turns.used + 1 } });
  const res = await call(r, () => r.deps.buildTurn({ connectorId: r.m.builder.id, prompt, system, signal: r.signal }), true);
  // Une panne de l'IA n'est pas un tour réussi, même si le projet existe déjà : on la montre au lieu d'évaluer un projet inchangé.
  if (res.status === "error" && res.files > 0) throw new Halt("failed", `L'IA n'a pas pu terminer ce tour (${court(res.text || "panne", 160)}). Votre projet est gardé ; écrivez « continue » pour réessayer.`);
  const vide = res.status === "error" || (!res.projectChanged && res.files === 0);
  r.empty = vide ? r.empty + 1 : 0;
  return !vide;
}

// --- 3. Contrôles et relecture -------------------------------------------------------------------------

// Seuls les libellés cités après « bouton », « lien » ou « cliquer » sont des boutons promis (pas un titre ou un champ cité entre guillemets).
// Ni la demande de l'utilisateur (« supprime le bouton « Réserver » »), ni, lors d'un changement, un critère que la relecture n'a pas pu vérifier (contredit par le changement) ne promettent un bouton.
const boutonsDe = (plan: MissionPlan, modif: boolean): string[] => plan.criteria.filter((c) => !/^(?:Changement demandé|Réponse donnée) :/.test(c.text) && !(modif && c.status === "non_teste" && c.note)).flatMap((c) => [...c.text.matchAll(/(?<!\p{L})(?:bouton|lien|cliqu\p{L}*)(?!\p{L})[^«"»]{0,30}[«"]([^»"]{1,40})[»"]/giu)].map((x) => x[1]!.trim()));

/** Du texte : pas d'octet nul au début (un .txt, .csv ou .xml se lit ; une image ou une police non). */
const estTexte = (buf: Buffer): boolean => !buf.subarray(0, 4096).includes(0);

/** Ce que le relecteur voit : la liste de tous les fichiers, puis les textes (pages d'abord), 80 Ko au plus, avec ce qui est coupé ou non montré. */
function texteDuProjet(files: ReadonlyMap<string, Buffer>): string {
  const paths = [...files.keys()];
  const liste = paths.slice(0, 200).map((p) => `- ${p}${estTexte(files.get(p)!) ? "" : " (non montré : ce n'est pas du texte)"}`);
  if (paths.length > 200) liste.push(`- … et ${paths.length - 200} autres fichiers non montrés`);
  let out = `Liste des fichiers :\n${liste.join("\n")}\n`;
  const lisibles = paths.filter((p) => estTexte(files.get(p)!)).sort((a, b) => Number(/\.html?$/i.test(b)) - Number(/\.html?$/i.test(a)));
  let reste = Math.max(0, REVIEW_BYTES - out.length);
  lisibles.forEach((path, i) => {
    const part = Math.floor(reste / (lisibles.length - i)); // le budget se partage ; ce qu'un petit fichier n'utilise pas profite aux suivants
    const texte = files.get(path)!.toString("utf8");
    const montre = texte.length > part ? `${texte.slice(0, part)}\n[coupé : la suite de ce fichier n'est pas montrée]` : texte;
    out += `=== ${path} ===\n${montre}\n`;
    reste -= Math.min(texte.length, part);
  });
  return out;
}

async function review(r: Run, files: ReadonlyMap<string, Buffer>): Promise<{ criteria: MissionCriterion[]; problems: string[]; unreadable: boolean; seul: boolean; erreur: boolean }> {
  const plan = r.m.plan!;
  let seul = r.m.reviewer === null || r.autreHS;
  let reviewer = seul ? r.m.builder : r.m.reviewer!;
  let erreur = r.autreHS;
  sync(r, { live: `${reviewer.name} relit le travail` });
  const prompt = reviewPrompt(plan, texteDuProjet(files));
  for (let essai = 0; essai < 2; essai++) {
    let res: Awaited<ReturnType<typeof ask>>;
    try {
      res = await ask(r, reviewer.id, seul ? ROLE_REVIEW_ALONE : ROLE_REVIEW, prompt);
      if (res.status === "error" && !seul) { erreur = r.autreHS = true; throw new Halt("stopped", "", true); } // l'autre IA ne répond pas : même repli que la pause, et on ne la rappelle plus
    } catch (e) {
      // L'autre IA est en pause : la constructrice relit seule plutôt que de tout arrêter.
      if (e instanceof Halt && e.pause && !seul) { reviewer = r.m.builder; seul = true; sync(r, { live: `${reviewer.name} relit le travail` }); continue; }
      throw e;
    }
    const v = res.status === "done" ? parseVerdict(res.text) : null;
    if (v) return { criteria: applyVerdict(plan.criteria, v, "La relecture ne l'a pas vérifié."), problems: v.problems, unreadable: false, seul, erreur };
  }
  return { criteria: applyVerdict(plan.criteria, null, "La relecture n'a pas pu être lue."), problems: [], unreadable: true, seul, erreur };
}

async function evaluate(r: Run): Promise<Version> {
  sync(r, { state: "reviewing", step: 3, live: "Je vérifie les liens, les images et les boutons" });
  const files = new Map(r.deps.readProject(r.m.conversationId));
  const rev = await review(r, files);
  sync(r, { plan: { ...r.m.plan!, criteria: rev.criteria } });
  // Les contrôles passent après la relecture : un ancien critère contredit par le changement ne promet plus son bouton.
  const findings = r.controler(files, { boutons: boutonsDe(r.m.plan!, r.modif) });
  sync(r, { findings, hasPreview: [...files.keys()].some((p) => /\.html?$/i.test(p)) });
  return { files, findings, ...rev, fixed: [...r.fixed] };
}

const parfait = (v: Version): boolean => !v.nonRelue && v.findings.length === 0 && v.problems.length === 0 && v.criteria.every((c) => c.status === "tenu");
/** Plus de critères tenus, puis moins de constats et de problèmes relevés par la relecture. */
const defauts = (v: Version): number => v.findings.length + v.problems.length + (v.nonRelue ? 1 : 0); // une version reprise sans sa relecture ne vaut pas une version relue
const meilleure = (a: Version, b: Version): boolean => tenus(a.criteria) > tenus(b.criteria) || (tenus(a.criteria) === tenus(b.criteria) && defauts(a) < defauts(b));

/** Jusqu'à 3 problèmes : les constats d'abord, mais une place au moins est gardée aux critères non tenus (la vraie demande), puis ce que le relecteur ajoute. */
function problemesA(v: Version): string[] {
  const nonTenus = v.criteria.filter((c) => c.status === "non_tenu").map((c) => `Critère non tenu : ${c.text}${c.note ? ` (${c.note})` : ""}`);
  const constats = v.findings.map((f) => f.message);
  const premiers = constats.slice(0, nonTenus.length ? 2 : 3);
  return [...premiers, ...nonTenus, ...constats.slice(premiers.length), ...v.problems].slice(0, 3);
}

// --- La boucle -------------------------------------------------------------------------------------------

/** Construit, contrôle, fait relire, corrige. S'arrête sur « tout tenu », un plafond, ou l'absence de progrès. */
export async function conduct(r: Run, firstPrompt: string, firstLive: string, maxFixes: number, firstFix = false): Promise<void> {
  let prompt = firstPrompt; let base = firstPrompt; let live = firstLive; let fix = firstFix; let fixes = 0; let sansProgres = 0;
  for (;;) {
    const produit = await build(r, prompt, fix ? ROLE_FIX : ROLE_BUILD, fix, live);
    if (!produit) {
      if (r.empty >= 2 || r.m.turns.used >= r.m.turns.max) throw new Halt("failed", "Je n'ai pas réussi à construire quoi que ce soit : l'IA n'a produit aucun fichier. Vous pouvez reformuler votre demande ou réessayer plus tard.");
      prompt = emptyPrompt(base); live = "Je recommence la construction"; fix = false;
      continue;
    }
    const v = await evaluate(r);
    r.last = v; r.dirty = false;
    if (!r.best) r.best = v;
    else if (meilleure(v, r.best)) { r.best = v; sansProgres = 0; } else sansProgres++;
    if (!r.best.nonRelue) sync(r, { reviewProblems: r.best.problems }); // les problèmes de la version gardée survivent à un arrêt et à une reprise
    if (parfait(v)) return;
    const problemes = problemesA(v);
    if (sansProgres >= 2) { r.limit = "mes corrections n'amélioraient plus rien"; return; }
    if (fixes >= maxFixes) { r.limit = "j'ai fait le nombre de corrections prévu"; return; }
    if (r.m.turns.used >= r.m.turns.max) { r.limit = "j'ai atteint le nombre de tours prévu"; return; }
    if (problemes.length === 0) return; // rien de précis à corriger (relecture illisible, par exemple)
    fixes++; fix = true;
    r.fixed.push(...problemes.filter((p) => !r.fixed.includes(p))); // un point non réglé revient au tour suivant : compté une fois
    prompt = base = fixPrompt(r.m.plan!, problemes, r.m.consigne); live = phraseCorrection(problemes);
  }
}

// --- Fin -------------------------------------------------------------------------------------------------

/** Remet la meilleure version si le projet gardé n'est pas elle (dernière version moins bonne, ou tour interrompu en cours d'écriture). Renvoie la version réellement gardée (null si on ne sait pas). */
function keepBest(r: Run): Version | null {
  const b = r.best ?? r.avant; // sans version évaluée, un changement interrompu rend le projet livré d'avant
  if (b && (r.dirty || r.last !== b)) {
    try { r.deps.writeProject(r.m.conversationId, b.files); r.last = b; r.dirty = false; }
    catch { return r.dirty ? null : r.last; } // le projet reste tel quel : c'est la dernière version évaluée
  }
  return b;
}

/** Ce que la version gardée a encore : un point envoyé au correcteur n'est réglé que si son critère est « tenu » (« pas testé » ne prouve rien). */
const resteEncore = (b: Version, p: string): boolean =>
  b.findings.some((f) => f.message === p) || b.problems.includes(p) || b.criteria.some((c) => c.status !== "tenu" && p.startsWith(`Critère non tenu : ${c.text}`));

/** La ligne « corrigé » : seulement les points réglés ; les corrections tentées sans succès sont dites telles. */
function bilanCorrection(b: Version): string {
  const regles = b.fixed.filter((p) => !resteEncore(b, p));
  const rates = b.fixed.length - regles.length;
  if (!regles.length) return rates ? `J'ai essayé de corriger ${pluriel(rates, "point")} sans y arriver.` : "Rien à corriger.";
  return `${bilanCorriges(regles)}${rates ? ` Je n'ai pas réussi à en régler ${rates} autre${rates > 1 ? "s" : ""}.` : ""}`;
}

/** « a ; b ; c et 2 autres » : trois éléments au plus, pour que la ligne reste lisible. */
const liste = (items: string[]): string => (items.length > 3 ? `${items.slice(0, 3).join(" ; ")} et ${items.length - 3} autres` : items.join(" ; "));

function summarize(r: Run, b: Version, ecartee = false): MissionSummary3 {
  const nom = r.m.reviewer?.name;
  const pasTenus = b.criteria.filter((c) => c.status !== "tenu");
  const constats = b.findings.map((f) => f.message);
  const rienVerifie = b.criteria.length > 0 && b.criteria.every((c) => c.status === "non_teste");
  // Un point pas tenu donne la raison courte de la relecture (sa note), pas seulement le critère.
  const raison = (c: MissionCriterion): string => { const n = c.status === "non_tenu" && c.note ? point(c.note, 70) : null; return `${libelle(c.text, 50)} (${c.status === "non_teste" ? "pas testé" : `pas tenu${n ? ` : ${n}` : ""}`})`; };
  const relevés = b.problems.map((p) => point(p, 70) ?? "un point relevé par la relecture"); // les problèmes que la relecture a signalés et qui restent
  const reste = [...pasTenus.map(raison), ...constats, ...relevés];
  const fin = [
    rienVerifie
      ? `Je n'ai pas pu faire vérifier les ${b.criteria.length} points prévus : ${b.unreadable ? "la relecture n'a pas abouti" : "la relecture ne s'est prononcée sur aucun"}.${constats.length ? ` Les contrôles ont aussi relevé : ${liste(constats)}.` : ""}`
      : reste.length ? `Je n'ai pas pu tout vérifier ou tenir : ${liste(reste)}.` : "Tout ce qui était prévu est tenu d'après mes contrôles et la relecture ; je n'ai pas ouvert la page dans un vrai navigateur.",
    r.limit ? `Je me suis arrêté parce que ${r.limit}.` : "",
    ecartee ? "Je n'ai pas pu remettre la meilleure version : le projet gardé est la dernière, et ce bilan la décrit." : "",
  ].filter(Boolean).join(" ");
  // La phrase sur la relecture ne dit « a relu » que si une relecture lisible a eu lieu.
  const relecture = b.unreadable ? `La relecture${nom ? ` par ${nom}` : ""} n'a pas pu se faire : la réponse n'était pas lisible.`
    : b.seul ? (nom ? `${nom} ${b.erreur ? "n'a pas répondu" : "était en pause"} : j'ai relu moi-même, en cherchant les défauts.` : "Aucune autre IA n'était disponible : j'ai relu moi-même, en cherchant les défauts.")
      : `${nom} a relu le travail.`;
  return {
    done: `J'ai ${r.modif ? "modifié" : r.reprise ? "repris" : "construit"} « ${r.m.title} » : ${r.m.plan!.goal}${/[.!?]$/.test(r.m.plan!.goal) ? "" : "."} ${relecture}`,
    fixed: bilanCorrection(b),
    untested: fin,
  };
}

export function finishReady(r: Run): void {
  const best = r.best!;
  const b = keepBest(r) ?? best; // le bilan décrit la version réellement gardée
  const files = r.deps.readProject(r.m.conversationId);
  sync(r, {
    state: "ready", step: 3, live: "C'est prêt", findings: b.findings, plan: { ...r.m.plan!, criteria: b.criteria }, ...(!b.nonRelue && { reviewProblems: b.problems }),
    hasPreview: [...files.keys()].some((p) => /\.html?$/i.test(p)), summary: summarize(r, b, b !== best), error: null, finishedAt: r.deps.now().toISOString(),
  });
  try { gardeEmpreinte(r.m.id, empreinteDe(files)); } catch { /* sans empreinte, « C'est bon » ne compare simplement rien */ }
}

/** Le projet gardé ; null si la lecture échoue (différent d'un dossier vide). */
const readGardes = (r: Run): ReadonlyMap<string, Buffer> | null => { try { return r.deps.readProject(r.m.conversationId); } catch { return null; } };

function finishHalted(r: Run, state: MissionState, error: string, lache = false): void {
  // Un tour lâché peut encore écrire : on ne remet rien (ce serait écrasé, ou recréerait un projet supprimé).
  const gardee = lache ? null : keepBest(r);
  // L'empreinte suit la version réellement gardée : « continue » ne réutilise ses critères que si le projet n'a pas changé depuis.
  if (gardee) try { gardeEmpreinte(r.m.id, empreinteDe(gardee.files)); } catch { /* sans empreinte, la reprise tient la version pour non relue */ }
  const b = r.best ?? r.avant;
  // Le plan redit les critères de la version gardée, pas ceux d'une version écartée.
  // Les critères ajoutés depuis (le changement demandé) sont gardés : « continue » doit encore le voir.
  const files = readGardes(r);
  const rendue = b && r.last === b ? { plan: { ...r.m.plan!, criteria: [...b.criteria, ...r.m.plan!.criteria.filter((c) => !b.criteria.some((x) => x.id === c.id))] }, findings: b.findings } : {};
  // Rien de gardé : on ne dit pas « votre projet est gardé tel quel ». L'aperçu se lit sur le projet gardé, pas sur la dernière version évaluée.
  // Lecture impossible : on ne devine rien, le message et l'aperçu restent comme ils étaient.
  const vide = files?.size === 0;
  sync(r, { state, live: state === "failed" ? "Je n'ai pas pu terminer" : "Arrêté", error: vide ? error.replace(/Votre projet est gardé( tel quel)?/, "Rien n'avait encore été construit") : error, ...(r.last && !r.last.nonRelue && { reviewProblems: r.last.problems }), ...(files && { hasPreview: [...files.keys()].some((p) => /\.html?$/i.test(p)) }), finishedAt: r.deps.now().toISOString(), ...rendue });
}

/** Écrit l'état final, deux fois si la base refuse une fois ; en dernier recours, un échec simple. Ne rejette jamais. */
// Si la base refuse tout, on réessaie plus tard : rendre la main avant laisserait une mission « en cours » qui bloque la discussion.
async function terminer(r: Run, fin: () => void): Promise<void> {
  // Dernier recours sans passer par les dépendances (horloge, diffusion) : la mission ne reste jamais « en cours » en base.
  const brut = (): void => {
    const at = new Date().toISOString();
    Object.assign(r.m, { state: "failed", live: "Je n'ai pas pu terminer", error: MSG_ECHEC, updatedAt: at, finishedAt: at });
    saveMission(r.m);
  };
  for (let essai = 0; ; essai++) {
    // Toute l'échelle à chaque fois : un essai raté a déjà marqué la mission « échouée » en mémoire, `fin` remet le vrai état.
    for (const f of [fin, fin, () => finishHalted(r, "failed", MSG_ECHEC), brut]) { try { f(); return; } catch { /* nouvel essai */ } }
    await new Promise((ok) => setTimeout(ok, Math.min(30_000, 1000 * 2 ** essai)).unref());
  }
}

/** Mène un cycle complet ; ne rejette jamais : toute erreur devient un état final avec une phrase humaine. */
export async function runCycle(r: Run, start: () => Promise<{ prompt: string; live: string; fix?: boolean }>, maxFixes: number): Promise<Mission> {
  let fin = (): void => finishReady(r);
  try {
    const { prompt, live, fix } = await start();
    await conduct(r, prompt, live, maxFixes, fix);
  } catch (e) {
    fin = e instanceof Halt ? () => finishHalted(r, e.state, e.message, e.lache) : () => finishHalted(r, "failed", MSG_ECHEC);
  }
  await terminer(r, fin);
  return structuredClone(r.m);
}

export const firstBuild = async (r: Run): Promise<{ prompt: string; live: string }> => {
  await makePlan(r);
  return { prompt: buildPrompt(r.m.request, r.m.plan!), live: "Je construis la première version" };
};

/** Le projet gardé avec les critères déjà jugés, s'il y en a (sinon rien à remettre plus tard). */
function gardee(r: Run, plan: MissionPlan): Version | null {
  const files = new Map(r.deps.readProject(r.m.conversationId));
  if (files.size === 0 || !plan.criteria.some((c) => c.status !== "non_teste")) return null;
  // Les critères jugés ne valent que pour le projet qui a été relu : si les fichiers ont changé depuis (ou si on ne peut pas le vérifier), la version est « non relue ».
  const meme = empreinteGardee(r.m.id) === empreinteDe(files);
  return { files, criteria: meme ? plan.criteria : plan.criteria.map((c) => ({ id: c.id, text: c.text, status: "non_teste" as const })), findings: meme ? r.m.findings : [], problems: meme ? r.m.reviewProblems ?? [] : [], nonRelue: !meme || r.m.reviewProblems === undefined, unreadable: false, seul: r.m.reviewer === null, erreur: false, fixed: [] };
}

/** Reprise ou changement : refait le plan s'il manque, puis une construction ciblée. Un changement entre au plan comme critère à vérifier. */
export const changeBuild = (r: Run, consigne: string, reprise: boolean, label = "Changement demandé", texte = consigne, gardeFiable = true) => async (): Promise<{ prompt: string; live: string; fix?: boolean }> => {
  if (!r.m.plan) await makePlan(r);
  let plan = r.m.plan!;
  if (reprise) {
    r.reprise = true;
    // La version déjà évaluée du projet gardé reste candidate à « meilleure version » (sauf si le dossier a pu être laissé à moitié écrit).
    const g = gardeFiable ? gardee(r, plan) : null;
    if (g) r.best = r.last = g;
    // Un projet avec des points non tenus : le constructeur reçoit ce qui manque, pas seulement « termine-le ».
    const manque = r.best && !parfait(r.best) ? problemesA(r.best) : [];
    if (manque.length) { r.fixed.push(...manque.filter((p) => !r.fixed.includes(p))); return { prompt: fixPrompt(plan, manque, r.m.consigne), live: "Je reprends la correction", fix: true }; }
    return { prompt: resumePrompt(r.m.request, plan, r.m.consigne), live: "Je reprends la construction" };
  }
  r.modif = true;
  // La réponse remplace le choix pris en attendant : on ne montre pas les deux à la constructrice.
  if (label === "Réponse donnée") plan = { ...plan, choices: plan.choices.filter((c) => !c.includes(`(${CHOIX_PRIS}`)) };
  const g = gardeFiable ? gardee(r, plan) : null;
  if (g) r.avant = r.last = g;
  plan = { ...plan, criteria: [...plan.criteria, { id: `c${plan.criteria.length + 1}`, text: `${label} : « ${court(texte, 200)} »`, status: "non_teste" }] };
  sync(r, { plan, consigne }); // le plan ne garde qu'un libellé court : la consigne entière reste là pour une reprise
  return { prompt: changePrompt(plan, consigne), live: "Je fais le changement demandé" };
};
