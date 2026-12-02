// Interface v2, écran Discuter : logique pure du fil et de la zone de saisie.
//
// Le fil se lit par tours (une demande, puis ce qui y répond). Un tour de
// conseil (mode débat) se reconnaît à ce que le serveur écrit réellement : la
// synthèse du juge (rôle `judge`, round 3) ou la lecture de consensus du
// round 1 (auteur `council`). Les autres tours se lisent à la suite.

import type { ConsensusCard } from "./consensus_card.ts";
import { MODE_LABEL } from "./modes.ts";
import { estimateTurnCost, type TurnEstimateInput } from "./turn_estimate.ts";
import type { Message, Mode } from "./types.ts";

export interface Turn {
  key: string;
  user: Message | null;
  replies: Message[];
}

/** Coupe le fil à chaque message de l'utilisateur. */
export function groupTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  for (const m of messages) {
    const last = turns[turns.length - 1];
    if (m.role === "user") turns.push({ key: m.id, user: m, replies: [] });
    else if (last) last.replies.push(m);
    else turns.push({ key: m.id, user: null, replies: [m] });
  }
  return turns;
}

export interface Opinion {
  authorId: string;
  name: string;
  judge: boolean;
  messages: Message[];
}

export interface CouncilView {
  synthesis: Message | null;
  /** Lecture de consensus du round 1, telle que le serveur l'écrit. */
  note: Message | null;
  opinions: Opinion[];
  /** Messages système et sorties hors round, rendus après les avis. */
  rest: Message[];
  /** Onglet ouvert par défaut : le juge, sinon la dernière IA qui a parlé. */
  current: string | null;
}

/** Tour de conseil, ou `null` : le tour se lit alors message après message. */
export function councilView(replies: Message[]): CouncilView | null {
  const synthesis = replies.find((m) => m.role === "judge" && m.round === 3) ?? null;
  const note = replies.find((m) => m.author_id === "council") ?? null;
  if (!synthesis && !note) return null;
  const opinions: Opinion[] = [];
  const rest: Message[] = [];
  let current: string | null = null;
  for (const m of replies) {
    if (m === synthesis || m === note) continue;
    // Seuls les rounds du conseil sont des avis : une sortie hors round (une
    // recherche /search ajoutée ensuite, round 0) reste à la suite.
    if (m.role !== "assistant" || m.round < 1) {
      rest.push(m);
      continue;
    }
    let o = opinions.find((x) => x.authorId === m.author_id);
    if (!o) {
      o = { authorId: m.author_id, name: m.author_name, judge: synthesis !== null && synthesis.author_id === m.author_id, messages: [] };
      opinions.push(o);
    }
    o.messages.push(m);
    current = m.author_id;
  }
  const judge = opinions.find((o) => o.judge);
  return { synthesis, note, opinions, rest, current: judge ? judge.authorId : current };
}

/** Nom du juge sans la mention « (juge) » que le serveur ajoute. */
export function judgeName(synthesis: Message): string {
  return synthesis.author_name.replace(/\s*\(juge\)$/u, "");
}

/** Un repère de round seulement quand le round change à l'intérieur du tour. */
export function roundBreak(replies: Message[], index: number): boolean {
  return index > 0 && replies[index].round > 0 && replies[index].round !== replies[index - 1].round;
}

/**
 * Lecture du 1er tour d'un débat, écrite par le serveur (« 🟢 Consensus du
 * council — Consensus UNANIME (3/3) : pour »), dite en langage clair. La
 * position est une heuristique de mots : sans position nette, on ne dit pas
 * « d'accord ».
 */
export function councilNote(content: string): string {
  // Une seule IA, ou aucune, ne fait pas un accord.
  if (/aucune opinion/u.test(content)) return "Aucune IA n’a répondu au 1er tour.";
  const unanimous = /UNANIME \((\d+)\/\d+\) : (\S+)/u.exec(content);
  if (unanimous && unanimous[1] === "1") return "Une seule IA a répondu au 1er tour.";
  if (unanimous) return unanimous[2] === "autre" ? `Les ${unanimous[1]} IA ont répondu, sans position nette.` : `Les ${unanimous[1]} IA sont d’accord.`;
  const majority = /MAJORITAIRE \((\d+)\/(\d+)\) : (\S+?)\.?(?:\s|$)/u.exec(content);
  if (majority) {
    return majority[3] === "autre" ? "Les IA ont répondu, sans position nette." : `Un point les divise : ${majority[1]} IA sur ${majority[2]} sont d’accord.`;
  }
  if (/Pas de consensus/u.test(content)) return "Les IA ne sont pas d’accord.";
  return content.replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

/** Tours d'un débat, dits simplement (sans « Round »). */
export function councilRound(round: number): string {
  if (round === 1) return "1er tour — chacun répond";
  if (round === 2) return "2e tour — chacun relit les autres";
  if (round === 3) return "Synthèse";
  // Le serveur range à +100 la réponse rédigée après l'exécution d'une action approuvée.
  if (round >= 100) return "Résultat de l’action";
  return `${round}e tour`;
}

export interface ConsensusView {
  heading: string;
  points: string[];
  verdicts: Array<{ id: string; text: string }>;
}

/** Verdict de la porte de consensus (mode discussion), dit simplement. */
export function consensusView(card: ConsensusCard): ConsensusView {
  const n = card.blockers.length;
  const heading =
    card.tone === "agree"
      ? `Les ${card.reviewers.length} IA sont d’accord`
      : card.tone === "disagree"
        ? n === 1 ? "Un point les divise" : n > 1 ? `${n} points les divisent` : "Les IA ne sont pas d’accord"
        : card.title;
  const verdicts = card.reviewers.map((r) => ({
    id: r.reviewerId,
    text: `${r.reviewerId === "claude" ? "Claude" : "Codex"} : ${
      r.error
        ? `indisponible (${r.error})`
        : r.verdict === "AGREE" ? "d’accord" : r.verdict === "DISAGREE" ? "en désaccord" : "avis invalide"
    }`,
  }));
  return { heading, points: card.blockers, verdicts };
}

/** « à 8 h 05 », heure locale, espaces insécables. */
export function messageTime(iso: string): string {
  const d = new Date(iso);
  return `à ${d.getHours()} h ${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Équipe, juge, mode et plafond enregistrés sur une demande (`meta.participant_ids`,
 * `judge_id`, `mode`, `max_rounds`), pour que Relancer rejoue le même tour ; `unavailable` liste
 * les IA qui ne peuvent plus répondre. `null` : aucune équipe enregistrée.
 */
export function recordedCast(
  user: Message | undefined,
  selectable: (id: string) => boolean,
): { participantIds: string[]; judgeId: string | undefined; unavailable: string[]; mode: Mode | undefined; maxRounds: number | undefined } | null {
  const ids = user?.meta?.participant_ids;
  if (!Array.isArray(ids)) return null;
  const recorded = ids.filter((id): id is string => typeof id === "string");
  if (recorded.length === 0) return null;
  const participantIds = recorded.filter(selectable);
  const judge = user?.meta?.judge_id;
  const mode = user?.meta?.mode;
  const rounds = user?.meta?.max_rounds;
  return {
    participantIds,
    judgeId: typeof judge === "string" && participantIds.includes(judge) ? judge : undefined,
    unavailable: recorded.filter((id) => !selectable(id)),
    // Demandes antérieures à l'enregistrement du mode : la relance prend le mode courant.
    mode: typeof mode === "string" && mode in MODE_LABEL ? mode as Mode : undefined,
    maxRounds: typeof rounds === "number" ? rounds : undefined,
  };
}

/** Libellé du bouton d'aiguillage : le mode, et combien d'IA il fait parler. */
export function routeLabel(mode: Mode, participants: number): string {
  return `${MODE_LABEL[mode]}, ${participants} IA`;
}

/**
 * Coût estimé du tour, avec l'estimation qui déclenche déjà la confirmation
 * avant envoi (lib/turn_estimate.ts), en dollars comme le budget du serveur.
 * Rien sans participant : il n'y a alors rien à estimer.
 */
export function routeCost(input: TurnEstimateInput, formatMoney?: (usd: number) => string): string | null {
  if (input.participantIds.length === 0) return null;
  const { usd, subscription } = estimateTurnCost(input);
  if (usd === null) return subscription ? "abonnement · coût non mesuré" : "coût inconnu";
  const amount = formatMoney ? formatMoney(usd) : `${usd.toLocaleString("fr-FR", { minimumFractionDigits: 4, maximumFractionDigits: 4 })} $`;
  return `repère API ≈ ${amount}${subscription ? " · abonnement/API" : ""}`;
}

/**
 * Coût estimé de la relance d'une demande avec un autre choix d'IA : la
 * demande, renvoyée avec l'historique qui la précède (comme à l'envoi).
 */
export function relaunchCost(messages: Message[], ask: Message, over: { mode: Mode; participantIds: string[] }, models?: Record<string, string>): string | null {
  const before = messages.slice(0, Math.max(0, messages.findIndex((m) => m.id === ask.id)));
  return routeCost({
    models, mode: over.mode, participantIds: over.participantIds, maxRounds: 0,
    promptChars: ask.content.length, historyChars: before.reduce((n, m) => n + m.content.length, 0),
  });
}

/** Avancement d'un débat, lu dans `round.start` ; `total` vaut 0 hors débat. */
export interface RoundProgress {
  round: number;
  total: number;
}

/**
 * Ligne d'avancement sous la réponse en cours : « 1er tour · Claude répond ».
 * Le tour n'est dit que lorsqu'il compte des IA (débat) ; la discussion
 * ouverte n'a qu'un « tour » qui n'apprend rien.
 */
export function progressText(progress: RoundProgress | null, replies: Message[]): string {
  const live = replies.filter((m) => m.status === "streaming" || m.status === "pending");
  const who = live.length === 0
    ? "boby prépare la réponse"
    : live.length === 1 ? `${live[0].author_name} répond` : `${live.length} IA répondent`;
  if (!progress || progress.total === 0) return who;
  return `${progress.round === 1 ? "1er" : `${progress.round}e`} tour · ${who}`;
}

/** Temps écoulé, compact : « 12 s », « 1 min 05 », « 1 h 02 ». */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")}`;
  return `${Math.floor(seconds / 3600)} h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}`;
}

/** La même durée en toutes lettres, pour les lecteurs d'écran : « 1 minute 5 secondes ». */
export function spokenElapsed(seconds: number): string {
  const unit = (n: number, word: string): string => `${n} ${word}${n > 1 ? "s" : ""}`;
  if (seconds < 60) return unit(seconds, "seconde");
  if (seconds < 3600) {
    const s = seconds % 60;
    return `${unit(Math.floor(seconds / 60), "minute")}${s ? ` ${unit(s, "seconde")}` : ""}`;
  }
  const m = Math.floor(seconds / 60) % 60;
  return `${unit(Math.floor(seconds / 3600), "heure")}${m ? ` ${unit(m, "minute")}` : ""}`;
}

/** Auteurs dont un message en erreur est un compte rendu (journal du moteur Projet, de l'agent), pas une IA à relancer. */
const REPORTERS = new Set(["engine", "agent"]);

/** Échec réel ou IA en pause ; une réponse interrompue avec du texte conservé reste lisible et relançable. */
export function failedReply(m: Message): boolean {
  if (REPORTERS.has(m.author_id)) return false;
  return (m.status === "error" && m.meta?.user_aborted !== true && m.meta?.provider_interrupted !== true) || m.status === "cooldown";
}

/**
 * Cause d'une réponse en erreur, telle que le serveur l'a écrite
 * (connectors/user_messages.ts) : sans le pictogramme de tête, et le
 * « Détail technique » mis à part pour être replié.
 */
export function errorCause(content: string): { cause: string; detail: string | null } {
  const text = content.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  if (!text) return { cause: "La réponse n’a pas abouti.", detail: null };
  const at = text.indexOf(" Détail technique : ");
  if (at < 0) return { cause: text, detail: null };
  return { cause: text.slice(0, at), detail: text.slice(at + " Détail technique : ".length) };
}


/** Raison d'une mise en pause (événement `cooldown`), en clair ; jamais le code brut. */
const PAUSE_REASON: Record<string, string> = {
  captcha: "vérification anti-robot demandée",
  "login-wall": "reconnexion nécessaire",
  "rate-limit": "limite de demandes atteinte",
  blocked: "accès bloqué",
};

export function pauseAlert(name: string, reason: string): string {
  return `${name} est en pause : ${PAUSE_REASON[reason] ?? "raison inconnue"}.`;
}
