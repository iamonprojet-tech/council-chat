// Assistants personnels : routes, IA imposée par le serveur, rôle et carnet dans la consigne.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-assistants-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_MEMORY_V2_ENABLED = "0";

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, db, getConversation, listMessages } = await import("../db.ts");
const { getConnector } = await import("../connectors/registry.ts");
const { runTurn } = await import("../orchestrator.ts");
const { createAssistant } = await import("./store.ts");
import type { AskRequest, ReplyChunk, ReplyHandle } from "../connectors/types.ts";

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie = "";
before(async () => {
  app = (await buildApp({ port: 9997 })).app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});
after(async () => { await app.close(); rmSync(TMP, { recursive: true, force: true }); });

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, auth = true) =>
  app.inject({ method, url, payload: payload as never, headers: auth ? { cookie } : {} });
const realAi = (): string => "claude";

test("routes : session exigée, champs validés, IA inconnue ou cachée refusée", async () => {
  assert.equal((await call("GET", "/api/assistants", undefined, false)).statusCode, 401);
  assert.equal((await call("POST", "/api/assistants", { name: "Léa", connectorId: "inconnue" })).statusCode, 400);
  assert.equal((await call("POST", "/api/assistants", { name: "Léa", connectorId: "mock" })).statusCode, 400, "le mock n'est pas proposable");
  assert.equal((await call("POST", "/api/assistants", { name: "  ", connectorId: realAi() })).statusCode, 400);
  assert.equal((await call("POST", "/api/assistants", { name: "x".repeat(61), connectorId: realAi() })).statusCode, 400);
  assert.equal((await call("PATCH", "/api/assistants/inconnu", { notes: "a" })).statusCode, 404);
  assert.equal((await call("POST", "/api/assistants/inconnu/conversations", {})).statusCode, 404);
});

test("cycle de vie : créer, modifier le carnet, ouvrir une conversation, supprimer sans perdre la conversation", async () => {
  const created = (await call("POST", "/api/assistants", { name: " Léa ", role: "Tu gères mes devis.", connectorId: realAi() })).json().assistant;
  assert.equal(created.name, "Léa");
  assert.equal((await call("PATCH", `/api/assistants/${created.id}`, { notes: "Mon client principal est Dupont." })).json().assistant.notes, "Mon client principal est Dupont.");
  assert.equal((await call("GET", "/api/assistants")).json().assistants.length, 1);
  const conv = (await call("POST", `/api/assistants/${created.id}/conversations`, {})).json();
  assert.equal(conv.assistant_id, created.id);
  assert.equal((await call("DELETE", `/api/assistants/${created.id}`)).statusCode, 200);
  assert.equal(getConversation(conv.id)?.assistant_id, null, "la conversation survit, sans lien");
});

test("deux fenêtres : modifier un champ déjà changé ailleurs est refusé (409), un autre champ passe", async () => {
  const a = (await call("POST", "/api/assistants", { name: "Duo", role: "rôle initial", connectorId: realAi() })).json().assistant;
  const patch = (body: object) => call("PATCH", `/api/assistants/${a.id}`, body);
  const lu = { role: "rôle initial", notes: "" };
  assert.equal((await patch({ role: "rôle de B", expected: lu })).statusCode, 200);
  // A (restée sur l'ancienne carte) change le même champ : refusé, rien n'est écrasé, l'état actuel est rendu.
  const refus = await patch({ role: "rôle de A", expected: lu });
  assert.equal(refus.statusCode, 409);
  assert.equal(refus.json().assistant.role, "rôle de B");
  // A change seulement son carnet : le rôle de B reste.
  const ok = await patch({ notes: "carnet de A", expected: lu });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().assistant.role, "rôle de B");
  assert.equal(ok.json().assistant.notes, "carnet de A");
  await call("DELETE", `/api/assistants/${a.id}`);
});

test("un tour : le serveur impose l'IA et le mode de l'assistant, et place rôle et carnet dans la consigne", async () => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const captured: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { captured.push(req); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    // Le mock n'est pas proposable par la route : on le lie directement, comme IA de test.
    const assistant = createAssistant({ name: "Léa", role: "Tu gères mes devis.", connectorId: "mock" });
    db.prepare("UPDATE assistants SET notes=? WHERE id=?").run("Mon client principal est Dupont.", assistant.id);
    const conv = (await call("POST", `/api/assistants/${assistant.id}/conversations`, {})).json();

    // Le client demande un débat entre deux autres IA : ignoré.
    await runTurn({ type: "send", conversationId: conv.id, mode: "debate", text: "Qui est mon client principal ?", participantIds: ["claude", "codex"], judgeId: "claude" }, () => {});
    assert.equal(captured.length, 1, "une seule IA répond : celle de l'assistant");
    const system = captured[0]!.system ?? "";
    assert.ok(system.startsWith("[Assistant] Dans cette conversation tu es « Léa »"), system.slice(0, 80));
    assert.ok(system.includes("Tu gères mes devis."));
    assert.ok(system.includes("Mon client principal est Dupont."));
    assert.equal(getConversation(conv.id)?.mode, "direct");
    assert.equal(getConversation(conv.id)?.title, "Léa · Qui est mon client principal ?");
    const reply = listMessages(conv.id).find((m) => m.role === "assistant")!;
    assert.equal(reply.author_id, "mock");
    assert.equal(reply.author_name, "Léa");

    // « Repartir d'ici » : la variante reste avec le même assistant.
    const fork = (await call("POST", `/api/conversations/${conv.id}/fork`, { messageId: reply.id })).json();
    assert.equal(fork.ok, true, JSON.stringify(fork));
    assert.equal(getConversation(fork.conversation.id)?.assistant_id, assistant.id);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

test("une conversation ordinaire n'est pas touchée", async () => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const captured: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { captured.push(req); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    const conv = (await call("POST", "/api/conversations", { title: "ordinaire" })).json();
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "bonjour", participantIds: ["mock"] }, () => {});
    assert.equal(captured.length, 1);
    assert.equal((captured[0]!.system ?? "").includes("[Assistant]"), false);
    assert.equal(listMessages(conv.id).find((m) => m.role === "assistant")!.author_name, mock.displayName);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

test("horaires : la routine d'un assistant écrit dans sa conversation, la reprend ensuite, et part avec lui", async () => {
  const { runAssistantRoutine } = await import("./scheduled.ts");
  const { createRoutine, getRoutine } = await import("../routines/store.ts");
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const captured: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { captured.push(req); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "point du matin : rien à signaler" }; };
  try {
    // La route refuse un assistant inconnu et n'accepte pas de conversation choisie par le client.
    const body = (action: unknown) => ({ name: "Point du matin", cron: "0 8 * * *", action });
    assert.equal((await call("POST", "/api/routines", body({ kind: "assistant_prompt", assistantId: "inconnu", prompt: "?" }))).statusCode, 400);
    const assistant = createAssistant({ name: "Zoé", role: "Tu fais le point.", connectorId: "mock" });
    const created = (await call("POST", "/api/routines", body({ kind: "assistant_prompt", assistantId: assistant.id, prompt: "Fais le point.", conversationId: "forcée" }))).json().routine;
    assert.deepEqual(created.action, { kind: "assistant_prompt", assistantId: assistant.id, prompt: "Fais le point." });

    const first = await runAssistantRoutine(created, created.action);
    assert.equal(first.text, "point du matin : rien à signaler");
    const bound = getRoutine(created.id)!.action as { conversationId?: string };
    const conv = getConversation(bound.conversationId!)!;
    assert.equal(conv.assistant_id, assistant.id);
    assert.ok((captured[0]!.system ?? "").includes("Tu fais le point."), "même chemin qu'un tour de chat : rôle dans la consigne");
    assert.deepEqual(listMessages(conv.id).map((m) => m.role), ["user", "assistant"]);

    // Deuxième passage : même conversation, qui s'allonge.
    await runAssistantRoutine(getRoutine(created.id)!, getRoutine(created.id)!.action as never);
    assert.equal((getRoutine(created.id)!.action as { conversationId?: string }).conversationId, conv.id);
    assert.equal(listMessages(conv.id).length, 4);

    // Supprimer l'assistant supprime ses horaires ; un horaire orphelin échoue clairement.
    assert.equal((await call("DELETE", `/api/assistants/${assistant.id}`)).statusCode, 200);
    assert.equal(getRoutine(created.id), null);
    await assert.rejects(runAssistantRoutine(created, created.action), /assistant supprimé/);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

test("construire : seulement avec la permission, son IA en tête, les autres gardées pour la critique", async () => {
  const { assistantTurn, assistantBuildBrief, getAssistant } = await import("./store.ts");
  const created = (await call("POST", "/api/assistants", { name: "Bâti", role: "Tu fais des sites sobres.", connectorId: "codex" })).json().assistant;
  assert.equal(created.can_build, 0, "permission éteinte à la création");
  const ask = { mode: "projet", participantIds: ["claude", "codex", "gemini"], judgeId: "claude" };

  // Sans permission : une demande de construction retombe en discussion.
  assert.deepEqual(assistantTurn(ask, getAssistant(created.id)!), { mode: "direct", participantIds: ["codex"], judgeId: undefined });

  assert.equal((await call("PATCH", `/api/assistants/${created.id}`, { canBuild: "oui" })).statusCode, 400);
  assert.equal((await call("PATCH", `/api/assistants/${created.id}`, { canBuild: true })).json().assistant.can_build, 1);
  const allowed = getAssistant(created.id)!;
  assert.deepEqual(assistantTurn(ask, allowed), { mode: "projet", participantIds: ["codex", "claude", "gemini"], judgeId: undefined });
  // Hors mode Projet, la permission ne change rien : aucun autre mode n'est ouvert.
  assert.deepEqual(assistantTurn({ ...ask, mode: "agentique" }, allowed), { mode: "direct", participantIds: ["codex"], judgeId: undefined });

  db.prepare("UPDATE assistants SET notes=? WHERE id=?").run("Couleur de la marque : vert sapin.", created.id);
  const brief = assistantBuildBrief(getAssistant(created.id)!);
  assert.match(brief, /« Bâti »/);
  assert.ok(brief.includes("Tu fais des sites sobres.") && brief.includes("vert sapin"));
});
