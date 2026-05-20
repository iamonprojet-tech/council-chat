// Moteur d'orchestration de la conversation : modes direct / group / debate.
// Persiste les messages, diffuse les événements temps réel, gère les
// erreurs et les cooldowns Tier 2 sans jamais réessayer en aveugle.
import {
  bindAttachmentsToMessage,
  getAttachment,
  getConversation,
  insertMessage,
  listMessages,
  updateMessage,
  type Attachment,
  type Message,
} from "./db.ts";
import { log } from "./logger.ts";
import { redactText } from "./redact.ts";
import type { Emit, SendCommand } from "./protocol.ts";
import { getConnector, getCooldown, isEnabled, setCooldown } from "./connectors/registry.ts";
import {
  CooldownError,
  type AskRequest,
  type ChatTurn,
  type Connector,
} from "./connectors/types.ts";
import {
  DEBATE_R1_SYSTEM,
  DEBATE_R2_SYSTEM,
  JUDGE_SYSTEM,
  buildDebateDigest,
  judgePrompt,
} from "./judge.ts";

/**
 * Construit le prompt utilisateur enrichi des attachments. Pour chaque
 * fichier texte / PDF, on inclut son nom + le texte extrait (déjà borné
 * à TEXT_EXCERPT_LIMIT côté DB). Pour les images, on indique juste le
 * nom — les CLI text-only ne peuvent pas les "voir" mais l'IA sait
 * qu'elles existent dans la conversation.
 */
function buildPromptWithAttachments(text: string, attachments: Attachment[]): string {
  if (attachments.length === 0) return text;
  const blocks: string[] = [];
  for (const a of attachments) {
    if (a.kind === "image") {
      blocks.push(`[Image jointe : ${a.filename} (${a.mimetype}, ${Math.round(a.size_bytes / 1024)} KB) — contenu binaire non transmis aux CLI text-only]`);
    } else if (a.kind === "pdf") {
      const body = a.text_excerpt && a.text_excerpt.trim().length > 0
        ? a.text_excerpt
        : "[Texte non extractible — PDF scanné ou protégé]";
      blocks.push(`[Pièce jointe — PDF : ${a.filename}]\n${body}`);
    } else {
      const body = a.text_excerpt ?? "[Contenu non lisible]";
      blocks.push(`[Pièce jointe — ${a.mimetype || "texte"} : ${a.filename}]\n${body}`);
    }
  }
  return [text, ...blocks].filter((s) => s.trim().length > 0).join("\n\n");
}

/** Transforme l'historique persisté en contexte pour les connecteurs. */
function historyTurns(conversationId: string): ChatTurn[] {
  return listMessages(conversationId)
    .filter((m) => m.status === "done" && m.content.trim() !== "")
    .map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      name: m.role === "user" ? "Vous" : m.author_name,
      content: m.content,
    }));
}

/** Exécute un connecteur pour un tour : crée le message, streame, persiste. */
async function runConnector(
  c: Connector,
  conversationId: string,
  req: AskRequest,
  round: number,
  emit: Emit,
  role: Message["role"] = "assistant",
): Promise<Message> {
  const msg = insertMessage({
    conversation_id: conversationId,
    role,
    author_id: c.id,
    author_name: role === "judge" ? `${c.displayName} (juge)` : c.displayName,
    tier: c.tier,
    round,
    content: "",
    status: "streaming",
  });
  emit({ type: "message.created", message: msg });

  // Connecteur Tier 2 déjà en cooldown : on n'essaie même pas.
  const cd = getCooldown(c.id);
  if (cd > 0) {
    const note = `⚠️ ${c.displayName} en cooldown jusqu'à ${new Date(cd).toLocaleTimeString("fr-FR")}.`;
    updateMessage(msg.id, { content: note, status: "cooldown" });
    emit({ type: "message.chunk", messageId: msg.id, delta: note });
    emit({ type: "message.done", messageId: msg.id, status: "cooldown" });
    return { ...msg, content: note, status: "cooldown" };
  }

  let content = "";
  try {
    const handle = await c.sendMessage(req);
    for await (const chunk of c.fetchReply(handle)) {
      if (req.signal?.aborted) break;
      content += chunk.delta;
      emit({ type: "message.chunk", messageId: msg.id, delta: chunk.delta });
    }
    updateMessage(msg.id, { content, status: "done" });
    emit({ type: "message.done", messageId: msg.id, status: "done" });
    log("orchestrator", { connector: c.id, round, chars: content.length });
    return { ...msg, content, status: "done" };
  } catch (err) {
    if (err instanceof CooldownError) {
      setCooldown(err.connectorId, err.cooldownUntil);
      const note =
        `⚠️ ${c.displayName} : ${err.reason} détecté. Connecteur basculé en ` +
        `cooldown — aucune nouvelle tentative automatique.`;
      updateMessage(msg.id, { content: note, status: "cooldown" });
      emit({ type: "message.chunk", messageId: msg.id, delta: note });
      emit({ type: "message.done", messageId: msg.id, status: "cooldown" });
      emit({
        type: "cooldown",
        connectorId: c.id,
        connectorName: c.displayName,
        reason: err.reason,
        until: err.cooldownUntil,
      });
      log("cooldown", { connector: c.id, reason: err.reason });
      return { ...msg, content: note, status: "cooldown" };
    }
    // Audit Codex P1 : redact le message d'erreur avant de le persister
    // en DB et de l'envoyer en clair sur le WebSocket. Les erreurs CLI
    // peuvent contenir des tokens / clés / chemins sensibles (ex: stderr
    // qui inclut un Authorization header, un .env path, etc.). Les logs
    // étaient déjà redactés via le redactor central — mais l'UI/DB
    // ne l'était pas.
    const rawEmsg = `⚠️ Erreur ${c.displayName} : ${
      err instanceof Error ? err.message : String(err)
    }`;
    const emsg = redactText(rawEmsg);
    updateMessage(msg.id, { content: emsg, status: "error" });
    emit({ type: "message.chunk", messageId: msg.id, delta: emsg });
    emit({ type: "message.done", messageId: msg.id, status: "error" });
    log("error", { connector: c.id, error: emsg });
    return { ...msg, content: emsg, status: "error" };
  }
}

function asTurns(messages: Message[]): ChatTurn[] {
  return messages
    .filter((m) => m.status === "done")
    .map((m) => ({
      role: "assistant" as const,
      name: m.author_name,
      content: m.content,
    }));
}

/** Résout les ids de participants en connecteurs réellement disponibles. */
function resolveParticipants(ids: string[], emit: Emit): Connector[] {
  const out: Connector[] = [];
  for (const id of ids) {
    const c = getConnector(id);
    if (!c) {
      emit({ type: "error", message: `Connecteur inconnu : ${id}` });
      continue;
    }
    if (!isEnabled(c)) {
      emit({
        type: "error",
        message: `${c.displayName} est désactivé (kill switch ou Tier 2 off) — ignoré.`,
      });
      continue;
    }
    out.push(c);
  }
  return out;
}

/** Point d'entrée : exécute un tour de conversation selon le mode choisi. */
export async function runTurn(input: SendCommand, emit: Emit, signal?: AbortSignal): Promise<void> {
  const { conversationId, mode, text } = input;
  try {
    // Validation : la conversation doit exister (audit Codex v0.2.0).
    const conv = getConversation(conversationId);
    if (!conv) {
      emit({ type: "error", message: "Conversation introuvable." });
      emit({ type: "turn.complete", conversationId });
      return;
    }
    const contextPath = conv.context_path ?? undefined;

    const participants = resolveParticipants(input.participantIds, emit);
    if (participants.length === 0) {
      emit({ type: "error", message: "Aucun participant disponible pour ce tour." });
      emit({ type: "turn.complete", conversationId });
      return;
    }

    // Contexte antérieur (avant le message courant).
    const priorHistory = historyTurns(conversationId);

    // Récupère et valide les attachments (doivent appartenir à cette conv).
    const validAttachments = (input.attachmentIds ?? [])
      .map((id) => getAttachment(id))
      .filter((a): a is Attachment => a !== null && a.conversation_id === conversationId);

    // Audit Codex P2 : si le client a envoyé un texte vide en s'appuyant
    // sur la présence d'attachmentIds, mais que ces IDs sont invalides /
    // d'une autre conv / déjà supprimés, on ne crée PAS un message vide.
    if (text.trim() === "" && validAttachments.length === 0) {
      emit({
        type: "error",
        message: "Message vide : aucun texte ni attachment valide à envoyer.",
      });
      emit({ type: "turn.complete", conversationId });
      return;
    }

    // Message utilisateur. Si des attachments sont présents, on les
    // mentionne dans le content stocké pour que la conversation reste
    // lisible quand on relit l'historique.
    const attachmentSummary = validAttachments.length > 0
      ? "\n\n" + validAttachments.map((a) => `📎 ${a.filename} (${a.kind})`).join("\n")
      : "";
    const userMsg = insertMessage({
      conversation_id: conversationId,
      role: "user",
      author_id: "user",
      author_name: "Vous",
      tier: 1,
      content: text + attachmentSummary,
      status: "done",
      meta: validAttachments.length > 0
        ? { attachmentIds: validAttachments.map((a) => a.id) }
        : undefined,
    });
    if (validAttachments.length > 0) {
      bindAttachmentsToMessage(validAttachments.map((a) => a.id), userMsg.id);
    }
    emit({ type: "message.created", message: userMsg });

    // Construit le prompt enrichi pour les IA : on injecte le contenu
    // texte des attachments (PDF extrait, fichier brut) ; les images sont
    // listées par nom seulement (les CLI text-only ne peuvent pas les
    // voir, mais l'IA sait qu'il y en a).
    const aiPrompt = buildPromptWithAttachments(text, validAttachments);

    if (mode === "direct") {
      await Promise.all(
        participants.map((c) =>
          runConnector(
            c,
            conversationId,
            { prompt: aiPrompt, history: priorHistory, contextPath, signal },
            0,
            emit,
          ),
        ),
      );
    } else if (mode === "group") {
      // Séquentiel : chaque IA voit les réponses précédentes de ce tour.
      const additions: ChatTurn[] = [];
      for (const c of participants) {
        if (signal?.aborted) break;
        const m = await runConnector(
          c,
          conversationId,
          { prompt: aiPrompt, history: [...priorHistory, ...additions], contextPath, signal },
          0,
          emit,
        );
        if (m.status === "done") {
          additions.push({ role: "assistant", name: m.author_name, content: m.content });
        }
      }
    } else if (mode === "discussion") {
      await runDiscussion(
        { ...input, text: aiPrompt },
        participants, priorHistory, emit, contextPath, signal,
      );
    } else {
      await runDebate(
        { ...input, text: aiPrompt },
        participants, priorHistory, emit, contextPath,
      );
    }

    emit({ type: "turn.complete", conversationId });
  } catch (err) {
    log("error", { scope: "runTurn", error: String(err) });
    emit({ type: "error", message: `Échec du tour : ${String(err)}` });
    emit({ type: "turn.complete", conversationId });
  }
}

/** Mode débat : round 1 indépendant → round 2 critiques → round 3 juge. */
async function runDebate(
  input: SendCommand,
  participants: Connector[],
  priorHistory: ChatTurn[],
  emit: Emit,
  contextPath: string | undefined,
): Promise<void> {
  const { conversationId, text } = input;
  const question: ChatTurn = { role: "user", name: "Vous", content: text };

  // --- Round 1 : réponses indépendantes ---
  emit({ type: "round.start", round: 1, label: "Round 1 — réponses indépendantes" });
  const r1 = await Promise.all(
    participants.map((c) =>
      runConnector(
        c,
        conversationId,
        { prompt: text, history: priorHistory, system: DEBATE_R1_SYSTEM, contextPath },
        1,
        emit,
      ),
    ),
  );

  // --- Round 2 : critiques croisées ---
  emit({ type: "round.start", round: 2, label: "Round 2 — critiques croisées" });
  const r2: Message[] = [];
  for (const c of participants) {
    const others = asTurns(r1.filter((m) => m.author_id !== c.id));
    const m = await runConnector(
      c,
      conversationId,
      {
        prompt:
          "Critique les réponses du round 1 ci-dessus, puis défends, " +
          "nuance ou corrige ta propre position.",
        history: [...priorHistory, question, ...others],
        system: DEBATE_R2_SYSTEM,
        contextPath,
      },
      2,
      emit,
    );
    r2.push(m);
  }

  // --- Round 3 : synthèse du juge ---
  emit({ type: "round.start", round: 3, label: "Round 3 — synthèse du juge" });
  const judge =
    participants.find((c) => c.id === input.judgeId) ??
    participants.find((c) => c.id === "claude") ??
    participants[0];
  const digest = buildDebateDigest([...r1, ...r2]);
  await runConnector(
    judge,
    conversationId,
    { prompt: judgePrompt(text, digest), history: [], system: JUDGE_SYSTEM, contextPath },
    3,
    emit,
    "judge",
  );
}

/**
 * Mode discussion : **salon dynamique** entre IA.
 * - Chaque IA peut s'adresser à une autre via "@nom" → tour mention-driven.
 * - Sinon round-robin, en sautant le dernier locuteur.
 * - Chaque IA peut répondre "PASS" si rien d'utile à ajouter.
 * - La discussion s'arrête quand toutes les IA passent 2 fois d'affilée,
 *   au Stop utilisateur, ou au plafond de messages (maxRounds × participants).
 */
async function runDiscussion(
  input: SendCommand,
  participants: Connector[],
  priorHistory: ChatTurn[],
  emit: Emit,
  contextPath: string | undefined,
  signal?: AbortSignal,
): Promise<void> {
  const { conversationId, text, maxRounds } = input;
  const question: ChatTurn = { role: "user", name: "Vous", content: text };
  const additions: ChatTurn[] = [question];

  // Mentions acceptées : @id (claude, codex…) ou @DisplayName.
  const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentionRegex = (p: Connector): RegExp =>
    new RegExp(`@(${escapeRe(p.id)}|${escapeRe(p.displayName)})\\b`, "i");

  // Annuaire des participants (pour le system prompt).
  const directory = participants
    .map((p) => `@${p.id} (${p.displayName})`)
    .join(", ");

  const max = Math.max(1, Math.min(maxRounds ?? 3, 10));
  const maxTotalMessages = max * participants.length;
  let messagesSpoken = 0;
  let consecutivePasses = 0;
  let lastSpeakerId: string | null = null;
  // Compteur de prises de parole par IA : assure que toutes parlent au moins
  // une fois avant qu'aucune ne parle deux fois (fairness, fix utilisateur).
  const turnCount = new Map<string, number>(participants.map((p) => [p.id, 0]));

  emit({ type: "round.start", round: 1, label: "Discussion ouverte" });

  while (
    messagesSpoken < maxTotalMessages &&
    consecutivePasses < participants.length * 2 &&
    !signal?.aborted
  ) {
    // Stratégie de sélection : ne peut JAMAIS parler 2 fois avant que les
    // autres aient eu leur tour. Mention = simple tie-breaker dans le groupe
    // des "moins parlants".
    const candidatesAll = participants.filter((p) => p.id !== lastSpeakerId);
    if (candidatesAll.length === 0) break;
    const minCount = Math.min(...candidatesAll.map((p) => turnCount.get(p.id) ?? 0));
    const fairGroup = candidatesAll.filter((p) => (turnCount.get(p.id) ?? 0) === minCount);

    let nextSpeaker: Connector | null = null;
    // 1) Mention valide UNIQUEMENT si l'IA mentionnée est dans le groupe fair.
    if (additions.length > 0 && fairGroup.length > 0) {
      const last = additions[additions.length - 1];
      for (const p of fairGroup) {
        if (mentionRegex(p).test(last.content)) {
          nextSpeaker = p;
          break;
        }
      }
    }
    // 2) Sinon, premier candidat du groupe fair (ordre original = round-robin).
    if (!nextSpeaker) {
      nextSpeaker = fairGroup[0];
    }
    if (!nextSpeaker) break;

    const others = participants
      .filter((p) => p.id !== nextSpeaker!.id)
      .map((p) => `@${p.id}`)
      .join(", ");

    const validMentions = participants.map((p) => `@${p.id}`).join(", ");
    const systemPrompt =
      `Tu es ${nextSpeaker.displayName} dans un salon de discussion entre IA. ` +
      `Participants : ${directory}.\n\n` +
      `RÈGLES STRICTES :\n` +
      `- Tu vois tout l'historique. RÉAGIS au dernier message ou à un point précis dit plus haut.\n` +
      `- Sois CONCIS (2-4 phrases max). Pas de monologue.\n` +
      `- Tu PEUX (et c'est encouragé) t'adresser à une autre IA par son alias : ${others}.\n` +
      `  Exemple : "@codex je suis pas d'accord sur X parce que…".\n\n` +
      `⚠️ MENTIONS VALIDES — UNIQUEMENT CETTE LISTE : ${validMentions}.\n` +
      `Tout autre "@xxx" que tu pourrais voir dans le contexte (chemins de fichiers ` +
      `du workspace, noms de modules, URLs, etc.) N'EST PAS un participant. ` +
      `NE tague JAMAIS de chemins de fichiers, de noms de docs, ou autres @xxx ` +
      `qui ne sont pas dans la liste ci-dessus. Adresse-toi UNIQUEMENT aux autres IA.\n\n` +
      `- Si tu n'as rien d'utile à ajouter sur ce qui vient d'être dit, réponds STRICTEMENT le mot ` +
      `\`PASS\` seul, rien d'autre. C'est OK et même souhaitable de passer plutôt que de meubler.\n` +
      `- N'écris pas "Je suis ${nextSpeaker.displayName}" — ton nom apparaît déjà dans la bulle.`;

    const m = await runConnector(
      nextSpeaker,
      conversationId,
      {
        prompt:
          "Ta tour. Réagis selon les règles ci-dessus, ou réponds PASS si tu préfères te taire.",
        history: [...priorHistory, ...additions],
        system: systemPrompt,
        contextPath,
        signal,
      },
      Math.floor(messagesSpoken / participants.length) + 1,
      emit,
    );

    messagesSpoken++;
    // Compte la prise de parole quel que soit le résultat (pass ou réponse) :
    // sinon une IA qui passe systématiquement serait éternellement
    // re-sélectionnée en bas du fairGroup.
    turnCount.set(nextSpeaker.id, (turnCount.get(nextSpeaker.id) ?? 0) + 1);

    if (m.status === "done") {
      const trimmed = m.content.trim();
      const isPass = /^PASS\b\.?$/i.test(trimmed) || trimmed === "";
      if (isPass) {
        consecutivePasses++;
        const passedContent = `(${nextSpeaker.displayName} passe son tour)`;
        const passedMeta = { ...(m.meta ?? {}), passed: true };
        updateMessage(m.id, {
          content: passedContent,
          status: "done",
          meta: passedMeta,
        });
        // Audit Codex P2 : l'UI gardait « PASS » jusqu'au refresh parce
        // qu'on ne notifiait pas le remplacement. Maintenant on émet un
        // event dédié que le client interprète comme « réécris ce
        // message complètement ».
        emit({
          type: "message.replaced",
          messageId: m.id,
          content: passedContent,
          meta: passedMeta,
        });
      } else {
        consecutivePasses = 0;
        additions.push({
          role: "assistant",
          name: m.author_name,
          content: m.content,
        });
      }
      lastSpeakerId = nextSpeaker.id;
    } else {
      // Erreur connecteur : on traite comme un pass pour ne pas boucler.
      consecutivePasses++;
      lastSpeakerId = nextSpeaker.id;
    }
  }
}
