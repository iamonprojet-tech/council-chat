// « Confier un projet » : point d'entrée du conducteur (création, réponse, lecture, reprise au démarrage).
import { randomUUID } from "node:crypto";
import { controler as controlerReel } from "./controles.ts";
import { ESTIMATE, changeBuild, court, firstBuild, newRun, runCycle, sync } from "./conducteur.ts";
import { MissionRefused, RUNNING, activeMission, aUnePlusRecente, empreinteDe, empreinteGardee, getMission, insertMission, listMissions, reconcileMissionsAtBoot } from "./store.ts";
import { propre } from "./roles.ts";
import type { Mission, MissionAnswer, MissionDeps } from "./types.ts";

export { MissionRefused, activeMission, getMission, listMissions, reconcileMissionsAtBoot };

const family = (id: string): string => (/codex|gpt|openai/i.test(id) ? "codex" : /claude|anthropic/i.test(id) ? "claude" : id);

/** L'IA qui relit : une autre que la constructrice, de préférence d'une autre famille. */
function pickReviewer(participants: ReturnType<MissionDeps["participants"]>, builderId: string) {
  const others = participants.filter((p) => p.id !== builderId);
  const r = others.find((p) => family(p.id) !== family(builderId)) ?? others[0];
  return r ? { id: r.id, name: r.name } : null;
}

export function runMission(opts: { conversationId: string; request: string; deps: MissionDeps; signal: AbortSignal; controler?: typeof controlerReel; maxTurns?: number }): { mission: Mission; done: Promise<Mission> } {
  const { deps } = opts;
  const parts = deps.participants();
  const builder = parts.find((p) => p.supportsAtelier);
  if (!builder) throw new MissionRefused("Aucune IA capable de construire n'est disponible pour le moment. Vérifiez que Claude ou Codex est connecté.");
  const now = deps.now().toISOString();
  const max = Math.min(12, Math.max(1, Math.floor(opts.maxTurns ?? 4)));
  const m: Mission = {
    id: randomUUID(), conversationId: opts.conversationId, request: opts.request, title: court(opts.request, 50), state: "planning", step: 1, live: "Je prépare le plan",
    plan: null, builder: { id: builder.id, name: builder.name }, reviewer: pickReviewer(parts, builder.id), turns: { used: 0, max }, calls: 0, estimate: ESTIMATE,
    findings: [], hasPreview: false, summary: null, question: null, error: null, startedAt: now, updatedAt: now, finishedAt: null,
  };
  insertMission(m);
  const r = newRun({ m, deps, signal: opts.signal, controler: opts.controler ?? controlerReel });
  const mission = structuredClone(m);
  try { deps.publish(structuredClone(m)); } catch { /* l'affichage ne doit pas empêcher le travail (comme dans sync) */ }
  return { mission, done: runCycle(r, () => firstBuild(r), 2) };
}

const REFUS_EN_COURS = "Je suis encore en train de travailler sur ce projet. Attendez la fin, ou appuyez sur Arrêter.";

/** Les refus d'une réponse, sans rien lancer ni écrire (la route les passe avant de parler de pause). */
export function verifierReponse(id: string, answer: MissionAnswer): Mission {
  const m = getMission(id);
  if (!m) throw new MissionRefused("Ce projet n'existe plus.");
  if ((RUNNING as readonly string[]).includes(m.state)) throw new MissionRefused(REFUS_EN_COURS);
  if (aUnePlusRecente(m)) throw new MissionRefused("Ce projet a été remplacé par un plus récent dans cette discussion.");
  if (answer.kind === "ok") {
    if (m.state !== "ready") throw new MissionRefused("Il n'y a pas encore de résultat à valider.");
    return m;
  }
  if (!answer.text.trim()) throw new MissionRefused("Écrivez ce que vous voulez changer ou répondre.");
  if (m.state === "done") throw new MissionRefused("Ce projet est déjà validé. Confiez-moi un nouveau projet pour aller plus loin.");
  if (activeMission(m.conversationId)) throw new MissionRefused("Un projet est déjà en cours dans cette discussion.");
  return m;
}

export function answerMission(id: string, answer: MissionAnswer, opts: { deps: MissionDeps; signal: AbortSignal; controler?: typeof controlerReel }): { mission: Mission; done: Promise<Mission> | null } {
  const m = verifierReponse(id, answer);
  const r = newRun({ m, deps: opts.deps, signal: opts.signal, controler: opts.controler ?? controlerReel });
  if (answer.kind === "ok") {
    // Le projet gardé a pu changer depuis la relecture (un message normal dans la discussion) : le bilan le dit.
    let change = false;
    try { const avant = empreinteGardee(m.id); change = avant !== null && avant !== empreinteDe(opts.deps.readProject(m.conversationId)); } catch { /* rien à comparer */ }
    const summary = change && m.summary ? { ...m.summary, untested: `${m.summary.untested} Le projet a été modifié après ma relecture : ces contrôles ne portent pas sur la version validée.` } : m.summary;
    sync(r, { state: "done", live: "Projet validé", summary, finishedAt: opts.deps.now().toISOString() });
    return { mission: structuredClone(m), done: null };
  }
  const text = answer.text.trim();
  // « continue », « oui, continue s'il te plaît », « reprends » : reprendre, pas un changement à faire.
  // Rien d'autre que le mot (et une politesse) : « reprends le titre en rouge » est un vrai changement.
  const reprise = /^(?:(?:oui|ok|alors)\W+)?(?:continue|continuez|reprends|reprenez)(?:\W+(?:s'il (?:te|vous) pla[iî]t|merci|svp))?\W*$/iu.test(text);
  const gardeFiable = m.state === "ready" || m.state === "stopped"; // après une panne ou une fermeture, le dossier peut être à moitié écrit
  const consigne = answer.kind === "reply" && m.question ? `À la question « ${propre(m.question.replace(/ \(en attendant, j'ai pris : [\s\S]*\)$/, ""))} », l'utilisateur répond : ${text}` : text;
  sync(r, { state: "building", step: 2, live: "Je fais le changement demandé", summary: null, error: null, finishedAt: null, question: null, turns: { used: m.turns.used, max: m.turns.used + 2 } });
  return { mission: structuredClone(m), done: runCycle(r, changeBuild(r, consigne, reprise, answer.kind === "reply" ? "Réponse donnée" : "Changement demandé", text, gardeFiable), 1) };
}
