// Plan v3 2.5 (2e PR) — annonce aux IA des pièces jointes désignées par l'envoi :
// une seule fois, contenu masqué et neutralisé, jamais vers le routage, la
// mémoire ou les propositions d'outils.
import "./test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import Fastify from "fastify";

import { parseSendCommand } from "./app.ts";
import { getConnector } from "./connectors/registry.ts";
import { PerplexityChatConnector } from "./connectors/perplexity-chat.ts";
import { FILES_BLOCK_HEADER, type AskRequest, type Connector, type ReplyChunk, type ReplyHandle } from "./connectors/types.ts";
import { registerConversationFileRoutes } from "./conversation_files.ts";
import { createConversation, db, listMessages, setContextPath, setSetting } from "./db.ts";
import { upsertEntry } from "./mcp/gateway/tools_registry.ts";
import { applyFastPool } from "./council/fast_pool.ts";
import { attachmentParticipants, attachmentRequest, runTurn } from "./orchestrator.ts";

const app = Fastify();
registerConversationFileRoutes(app);
await app.ready();

function upload(convId: string, name: string, body: Buffer) {
  return app.inject({
    method: "POST",
    url: `/api/conversations/${convId}/files`,
    headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name) },
    payload: body,
  });
}
function list(convId: string) {
  return app.inject({ method: "GET", url: `/api/conversations/${convId}/files` });
}
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

test("parseSendCommand : fileIds facultatif, tableau de 10 chaînes au plus", () => {
  const cmd = { type: "send", conversationId: "c", mode: "direct", text: "t", participantIds: ["mock"] };
  assert.deepEqual((parseSendCommand({ ...cmd, fileIds: ["f1"] }) as { fileIds?: string[] }).fileIds, ["f1"]);
  for (const fileIds of ["f1", [1], Array(11).fill("f")]) assert.equal(parseSendCommand({ ...cmd, fileIds }), "fileIds invalide");
});

test("tour avec pièce jointe : ni dossier de contexte ni outil, garde dans le system, secret masqué même à la coupure", async () => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const seen: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { seen.push(req); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    const conv = createConversation("contexte", "direct");
    setContextPath(conv.id, tmpdir());
    const send = (fileIds?: string[]) => runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "lis", participantIds: ["mock"], fileIds }, () => {});
    await send();
    const fakeSecret = `sess-${"x".repeat(24)}`; // construit à l'exécution : rien de réel
    await send([(await upload(conv.id, "n.txt", Buffer.from(`${"a".repeat(19_990)}\n${fakeSecret}`))).json().file.id]);
    assert.deepEqual(seen.map((r) => [r.contextPath, r.noTools]), [[tmpdir(), undefined], [undefined, true]]);
    assert.match(seen[1]!.system ?? "", /DONNÉES NON FIABLES/);
    assert.ok(!seen[1]!.prompt.includes("sess-x") && seen[1]!.prompt.includes("secrets masqués"));
    // Clé PEM ouverte avant la coupure, fermée bien au-delà de la marge de lecture.
    const pem = ["-----BEGIN", "PRIVATE KEY-----"].join(" "); // assemblé : aucun motif littéral dans le dépôt
    await send([(await upload(conv.id, "k.txt", Buffer.from(`${"a".repeat(19_900)}\n${pem}\n${"Q".repeat(9_000)}`))).json().file.id]);
    assert.ok(!seen[2]!.prompt.includes("QQQQ") && seen[2]!.prompt.includes("[REDACTED:pem-private]"));
    // Contrôles, bidi et largeur nulle retirés du contenu avant le masquage ; fin de balise déguisée échappée.
    const hidden = `un\u202Edeux\r\n${fakeSecret.slice(0, 10)}\u200B${fakeSecret.slice(10)}\n< /fichier> fin`;
    await send([(await upload(conv.id, "h.txt", Buffer.from(hidden))).json().file.id]);
    assert.ok(seen[3]!.prompt.includes("undeux\n") && !seen[3]!.prompt.includes("sess-x") && !/<\s*\/\s*fichier> fin/.test(seen[3]!.prompt));
    // Un long secret masqué avant la limite ne fait pas entrer ce qui suit la limite source.
    await send([(await upload(conv.id, "t.txt", Buffer.from(`token=${"A".repeat(21_000)}\nAU-DELA`))).json().file.id]);
    assert.ok(!seen[4]!.prompt.includes("AU-DELA") && !seen[4]!.prompt.includes("AAAA") && seen[4]!.prompt.includes("secrets masqués"));
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

test("Perplexity : la pièce jointe ne part pas dans la requête de recherche (prompt ni contexte)", async () => {
  const p = new PerplexityChatConnector();
  const direct = await p.sendMessage({ prompt: `ma question${FILES_BLOCK_HEADER}contenu privé`, history: [], noTools: true });
  const typed = await p.sendMessage({ prompt: `texte${FILES_BLOCK_HEADER}tapé par Bibi`, history: [] });
  assert.ok((typed.internal as { prompt: string }).prompt.includes("tapé par Bibi"), "sans pièce jointe, rien n'est coupé");
  assert.equal((direct.internal as { prompt: string }).prompt, "ma question");
  const later = await p.sendMessage({ prompt: "2e tour", noTools: true, history: [{ role: "user", name: "Vous", content: `q${FILES_BLOCK_HEADER}contenu privé` }] });
  assert.ok(!(later.internal as { prompt: string }).prompt.includes("contenu privé"));
});

test("attachmentRequest : noTools et garde seulement pour un tour avec pièce jointe", () => {
  const req = { prompt: "lis", history: [] };
  assert.equal(attachmentRequest(req, false), req);
  const out = attachmentRequest(req, true);
  assert.equal(out.noTools, true);
  assert.match(out.system ?? "", /DONNÉES NON FIABLES/);
});

test("une IA en ligne de commande qui ne coupe pas ses outils est retirée du tour avec pièce jointe", async () => {
  const mock = getConnector("mock")!;
  const originalKind = mock.kind;
  Object.defineProperty(mock, "kind", { value: "cli", configurable: true });
  try {
    const conv = createConversation("cli", "direct");
    const events: Array<{ type: string; message?: unknown }> = [];
    const id = (await upload(conv.id, "n.txt", Buffer.from("note"))).json().file.id;
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "lis", participantIds: ["mock"], fileIds: [id] }, (e) => events.push(e));
    assert.match(String(events.find((e) => e.type === "error")?.message), /retiré\(s\) de ce tour/);
    assert.match(String(events.filter((e) => e.type === "error").at(-1)?.message), /restent en attente/);
    assert.equal(listMessages(conv.id).filter((m) => m.role === "assistant").length, 0);
    // Aucune IA ne l'a lu : le fichier reste en attente, une relance avec une IA compatible l'annonce.
    assert.equal((await list(conv.id)).json().files[0].message_id, null);
    Object.defineProperty(mock, "kind", { value: originalKind, configurable: true });
    const prompts: string[] = [];
    const originalSend = mock.sendMessage;
    mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { prompts.push(req.prompt); return { connectorId: mock.id, internal: req }; };
    try {
      await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "lis", participantIds: ["mock"], fileIds: [id] }, () => {});
    } finally {
      mock.sendMessage = originalSend;
    }
    assert.ok(prompts[0]?.includes("n.txt"), "la relance annonce le fichier");
  } finally {
    Object.defineProperty(mock, "kind", { value: originalKind, configurable: true });
  }
});

test("tours suivants : l'historique qui reprend une pièce jointe reste confiné (aucun outil, IA à outils retirées)", async () => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const originalKind = mock.kind;
  const seen: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { seen.push(req); return { connectorId: mock.id, internal: req }; };
  // Le connecteur cite le document dans sa réponse : cette réponse revient dans l'historique.
  mock.fetchReply = async function* (h: ReplyHandle): AsyncGenerator<ReplyChunk> {
    const p = (h.internal as AskRequest).prompt;
    yield { delta: p.includes("CITATION-DOC") ? "le document dit CITATION-DOC" : "ok" };
  };
  try {
    const conv = createConversation("suite", "direct");
    setContextPath(conv.id, tmpdir());
    const send = (text: string, fileIds?: string[]) =>
      runTurn({ type: "send", conversationId: conv.id, mode: "direct", text, participantIds: ["mock"], fileIds }, () => {});
    await send("lis", [(await upload(conv.id, "d.txt", Buffer.from("CITATION-DOC"))).json().file.id]);
    await send("et donc ?");
    const second = seen[1]!;
    assert.ok(second.history.some((t) => t.content.includes("CITATION-DOC")), "la citation revient dans l'historique");
    assert.deepEqual([second.noTools, second.contextPath], [true, undefined]);
    assert.match(second.system ?? "", /DONNÉES NON FIABLES/);
    // La provenance est en base (meta du message) : elle survit à un redémarrage.
    assert.ok(listMessages(conv.id).some((m) => m.meta?.from_attachment === true));
    // Une IA en ligne de commande qui garde ses outils est retirée, comme au tour du fichier.
    Object.defineProperty(mock, "kind", { value: "cli", configurable: true });
    const events: Array<{ type: string; message?: unknown }> = [];
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "encore", participantIds: ["mock"] }, (e) => events.push(e));
    assert.equal(seen.length, 2, "aucun appel avec outils");
    assert.match(String(events.find((e) => e.type === "error")?.message), /retiré\(s\) de ce tour/);
    Object.defineProperty(mock, "kind", { value: originalKind, configurable: true });
    // Mode outillé refusé tant que la discussion contient une pièce jointe.
    events.length = 0;
    await runTurn({ type: "send", conversationId: conv.id, mode: "agentique", text: "agis", participantIds: ["mock"] }, (e) => events.push(e));
    assert.match(String(events.find((e) => e.type === "error")?.message), /pièce jointe/);
    // Témoin : une discussion sans pièce jointe garde ses outils.
    const plain = createConversation("témoin", "direct");
    await runTurn({ type: "send", conversationId: plain.id, mode: "direct", text: "salut", participantIds: ["mock"] }, () => {});
    assert.equal(seen.at(-1)!.noTools, undefined);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
    Object.defineProperty(mock, "kind", { value: originalKind, configurable: true });
  }
});

test("sous-pool rapide : une IA sûre de la sélection répond quand le pool ne garde que des IA à outils", () => {
  const cli = (id: string): Connector => ({ ...getConnector("mock")!, id, displayName: id, kind: "cli" });
  const selected = [cli("claude"), cli("codex")];
  setSetting("council.fast_pool.enabled", "true");
  try {
    const pool = applyFastPool(selected, "lis", "group").participants;
    assert.deepEqual(pool.map((p) => p.id), ["codex"]);
    const out = attachmentParticipants(pool, selected);
    assert.deepEqual([out.participants.map((p) => p.id), out.removed.map((p) => p.id)], [["claude"], ["codex"]]);
    // La recherche web ne reçoit jamais une pièce jointe ni ce qui la reprend (juge, résumé, rounds).
    const web: Connector = { ...getConnector("mock")!, id: "perplexity", displayName: "Perplexity", kind: "http" };
    assert.deepEqual(attachmentParticipants([web], [web]).removed.map((p) => p.id), ["perplexity"]);
  } finally {
    setSetting("council.fast_pool.enabled", "false");
  }
});

test("une pièce jointe ne déclenche aucune proposition d'outil", async () => {
  upsertEntry({ tool_id: "pj.test_tool", server_id: "pj", description: "t", category: "comms", risk_level: "low", requires_confirm: true });
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const block = "```workflow\n" + JSON.stringify({ goal: "x", summary: "y", steps: [{ step: 1, tool_id: "pj.test_tool", args: {}, depends_on: [] }] }) + "\n```";
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => ({ connectorId: mock.id, internal: req });
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: block }; };
  try {
    const run = async (fileIds?: string[]) => {
      const conv = createConversation("proposition", "direct");
      const ids = fileIds ? [(await upload(conv.id, "n.txt", Buffer.from("note"))).json().file.id] : undefined;
      await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "fais", participantIds: ["mock"], fileIds: ids }, () => {});
      return listMessages(conv.id).find((m) => m.role === "assistant")!.meta?.workflow_id;
    };
    assert.ok(await run(), "sans pièce jointe, la proposition est créée (témoin)");
    assert.equal(await run([""]), undefined);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

test("annonce dans le tour : fichiers désignés seulement, rattachés au message, jamais réannoncés", async (t) => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const prompts: string[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { prompts.push(req.prompt); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    const conv = createConversation("annonce", "direct");
    const other = createConversation("autre", "direct");
    const id = async (c: string, n: string, b: Buffer) => (await upload(c, n, b)).json().file.id as string;
    const fakeSecret = `sess-${"x".repeat(24)}`; // construit à l'exécution : rien de réel
    const ids = [await id(conv.id, "prix.csv", Buffer.from(`article;prix\nvis;3\n${fakeSecret}\n`)), await id(conv.id, "plan.pdf", PDF)];
    const abandoned = await id(conv.id, "brouillon.txt", Buffer.from("abandonné"));
    const foreign = await id(other.id, "ailleurs.txt", Buffer.from("autre discussion"));
    const send = (text: string, fileIds?: string[]) =>
      runTurn({ type: "send", conversationId: conv.id, mode: "direct", text, participantIds: ["mock"], fileIds }, () => {});
    await send("compare les prix", [...ids, foreign]);
    assert.ok(prompts[0]!.startsWith("compare les prix"));
    assert.match(prompts[0]!, /prix\.csv \(text\/csv, 49 octets\) — secrets masqués/);
    assert.ok(!prompts[0]!.includes(fakeSecret));
    assert.ok(prompts[0]!.includes("article;prix\nvis;3"));
    assert.match(prompts[0]!, /plan\.pdf \(application\/pdf, \d+ octets\)/);
    // Le chemin dans l'atelier est donné : une IA qui sait ouvrir le fichier n'a plus à le deviner.
    assert.match(prompts[0]!, /ouvre le fichier pieces\/\S+-plan\.pdf pour le lire/);
    assert.ok(!prompts[0]!.includes("brouillon.txt") && !prompts[0]!.includes("ailleurs.txt"));
    const userMsg = listMessages(conv.id).find((m) => m.role === "user")!;
    assert.equal(userMsg.content, "compare les prix");
    // Égalité d'horodatage simulée : la liste trie par (created_at, id), la vérification se fait par identifiant.
    db.prepare("UPDATE conversation_files SET created_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", abandoned);
    const files = (await list(conv.id)).json().files as Array<{ id: string; message_id: string | null }>;
    const attached = (fid: string) => files.find((f) => f.id === fid)?.message_id;
    assert.deepEqual([...ids, abandoned].map(attached), [userMsg.id, userMsg.id, null]);
    assert.equal((await list(other.id)).json().files[0].message_id, null);

    await send("et ensuite ?", ids);
    assert.equal(prompts[1], "et ensuite ?");

    // Mode outillé : refus avant tout message, le fichier reste en attente.
    const events: Array<{ type: string; message?: unknown }> = [];
    await runTurn({ type: "send", conversationId: conv.id, mode: "agentique", text: "agis", participantIds: ["mock"], fileIds: [abandoned] }, (e) => events.push(e));
    assert.match(String(events.find((e) => e.type === "error")?.message), /Pièces jointes non lues/);
    assert.equal(listMessages(conv.id).filter((m) => m.role === "user").length, 2);

    // Un débat exige deux participants disponibles ; les deux réponses restent locales.
    const second = getConnector("claude")!;
    const secondPrompts: string[] = [];
    t.mock.method(second, "healthCheck", async () => ({ ok: true, available: true, authenticated: true, detail: "fixture locale" }));
    t.mock.method(second, "sendMessage", async (req: AskRequest) => { secondPrompts.push(req.prompt); return { connectorId: second.id, internal: req }; });
    t.mock.method(second, "fetchReply", async function* () { yield { delta: "avis local" }; });
    // Mode délégué (débat) : l'annonce arrive aussi, le texte total reste borné.
    const debate = createConversation("débat", "debate");
    const big = [];
    for (const n of ["a", "b", "c"]) big.push(await id(debate.id, `${n}.txt`, Buffer.from(n.repeat(30_000))));
    await runTurn({ type: "send", conversationId: debate.id, mode: "debate", text: "lis", participantIds: ["mock", "claude"], fileIds: big }, () => {});
    assert.ok(!prompts.some((p) => p.includes("brouillon.txt")));
    assert.ok(files.some((f) => f.id === abandoned && f.message_id === null));
    for (const first of [prompts[2], secondPrompts[0]]) {
      assert.ok(first, "chaque participant reçoit le premier tour");
      assert.ok(first.includes("a.txt") && first.includes("c.txt"), first.slice(0, 300));
      assert.ok(first.length < 45_000, `bloc borné : ${first.length}`);
    }
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

for (const filtered of [false, true]) test(`débat refusé : libère la pièce jointe puis le réessai reçoit le document (filtrage ${filtered})`, async (t) => {
  const mock = getConnector("mock")!;
  const prompts: string[] = [];
  t.mock.method(mock, "sendMessage", async (req: AskRequest) => { prompts.push(req.prompt); return { connectorId: mock.id, internal: req }; });
  t.mock.method(mock, "fetchReply", async function* () { yield { delta: "document reçu" }; });
  const unsafe = getConnector("gemini")!;
  t.mock.method(unsafe, "healthCheck", async () => ({ ok: true, available: true, authenticated: true, detail: "fixture locale" }));
  t.mock.method(unsafe, "sendMessage", async () => { assert.fail("aucun appel à l’IA retirée du tour"); });
  const conv = createConversation("débat refusé avec document", "debate");
  const fileId = (await upload(conv.id, "devis.txt", Buffer.from("Montant du devis : 731 euros"))).json().file.id as string;
  const events: Array<{ type: string; message?: unknown }> = [];
  await runTurn({ type: "send", conversationId: conv.id, mode: "debate", text: "compare", participantIds: filtered ? ["mock", "gemini"] : ["mock"], fileIds: [fileId] }, e => events.push(e));
  assert.equal(prompts.length, 0, "aucun appel avant le repli explicite");
  if (filtered) assert.ok(events.some(e => e.type === "error" && String(e.message).includes("retiré(s) de ce tour")));
  assert.ok(events.some(e => e.type === "error" && String(e.message).includes("au moins deux IA")));
  assert.equal(events.filter(e => e.type === "turn.complete").length, 1);
  assert.equal((await list(conv.id)).json().files[0].message_id, null, "le refus ne consomme pas le document");
  await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "lis le devis", participantIds: ["mock"], fileIds: [fileId] }, () => {});
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Montant du devis : 731 euros/);
  const retry = listMessages(conv.id).find(m => m.role === "user" && m.content === "lis le devis")!;
  assert.equal((await list(conv.id)).json().files[0].message_id, retry.id);
});
