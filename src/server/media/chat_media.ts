// Photos et vidéos réalistes demandées dans une discussion, créées par fal.ai avec la clé de l'utilisateur.
//
// Parcours : l'IA écrit un bloc « boby-media » (voir answer_deliveries.ts) -> carte « Créer ? » dans le fil ->
// accord de l'utilisateur (un clic par création) -> ce module appelle le service -> fichier téléchargé côté serveur
// (adresse publique, 20 Mo, type vérifié) -> livré dans le fil comme les autres images et vidéos.
//
// Interface du service lue dans la documentation officielle (pas de mémoire) :
//   https://fal.ai/docs/model-apis/model-endpoints/queue  (POST queue.fal.run/{modèle}, en-tête « Authorization: Key … »,
//     la réponse donne status_url et response_url : on les suit tels quels, un chemin reconstruit renvoie 405)
//   https://fal.ai/models/fal-ai/flux/schnell/api  (entrée prompt ; sortie images[].url, content_type)
//   https://fal.ai/models/fal-ai/kling-video/v2.5-turbo/pro/text-to-video/api  (entrée prompt, duration "5"|"10" ; sortie video.url)
// Aucun appel réel n'a été essayé dans ce dépôt (pas de clé) : seuls des faux services testent ce module.

import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { db, getConversation, insertAuditEvent, insertMessage, updateMessage, type Message } from "../db.ts";
import { deleteSecret, getSecret, setSecret } from "../keychain.ts";
import { normalizeApprovalDecision } from "../approval_decision.ts";
import { MAX_FILE_BYTES, storeConversationFile } from "../conversation_files.ts";
import { refundSpend, reserveSpend } from "./budget.ts";
import { fetchPublicMediaResponse } from "./storage.ts";
import type { ServerEvent } from "../protocol.ts";

type Emit = (e: ServerEvent) => void;

export type MediaKind = "image" | "video";
const QUEUE = "https://queue.fal.run";
const MODEL: Record<MediaKind, string> = { image: "fal-ai/flux/schnell", video: "fal-ai/kling-video/v2.5-turbo/pro/text-to-video" };
const INPUT: Record<MediaKind, (prompt: string) => Record<string, unknown>> = {
  image: (prompt) => ({ prompt, num_images: 1 }),
  video: (prompt) => ({ prompt, duration: "5" }),
};
/** Estimation en dollars, affichée « environ » et comptée dans le plafond de dépenses (budget.ts). Tarif exact : fal.ai/pricing. */
export const ESTIMATE_USD: Record<MediaKind, number> = { image: 0.01, video: 0.5 };
const KEY_ACCOUNT = "fal-api-key";
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm" };

export class MediaError extends Error {}
export interface MediaDeps { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; maxWaitMs?: number }

export const hasMediaKey = (): boolean => !!getSecret(KEY_ACCOUNT);

const withinQueue = (u: unknown): string => {
  // La clé ne part que vers queue.fal.run : une adresse venue d'une réponse ne peut pas la détourner.
  if (typeof u !== "string" || !u.startsWith(`${QUEUE}/`)) throw new MediaError("Réponse inattendue du service d'images.");
  return u;
};

/** Crée le fichier demandé et rend ses octets. Les messages d'erreur sont en français et ne contiennent jamais la clé. */
export async function createMedia(kind: MediaKind, prompt: string, key: string, deps: MediaDeps = {}): Promise<{ bytes: Buffer; ext: string }> {
  const f = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const call = async (url: string, init: RequestInit = {}): Promise<unknown> => {
    const res = await f(url, { ...init, headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 401 || res.status === 403) throw new MediaError("Le service d'images a refusé votre clé. Vérifiez-la, ou ajoutez du crédit sur votre compte fal.ai.");
    if (!res.ok) throw new MediaError("Le service d'images a refusé la demande. Essayez avec une autre description.");
    return res.json().catch(() => { throw new MediaError("Réponse inattendue du service d'images."); });
  };
  const sub = (await call(`${QUEUE}/${MODEL[kind]}`, { method: "POST", body: JSON.stringify(INPUT[kind](prompt)) })) as Record<string, unknown>;
  const statusUrl = withinQueue(sub.status_url);
  const responseUrl = withinQueue(sub.response_url);
  const deadline = Date.now() + (deps.maxWaitMs ?? 5 * 60_000);
  for (;;) {
    const st = (await call(statusUrl)) as { status?: string; error?: unknown };
    if (st.status === "COMPLETED") {
      if (st.error) throw new MediaError("Le service n'a pas réussi à créer ce fichier. Essayez avec une autre description.");
      break;
    }
    if (Date.now() > deadline) throw new MediaError("La création prend trop de temps. Réessayez dans un instant.");
    await sleep(kind === "video" ? 4000 : 1500);
  }
  const out = (await call(responseUrl)) as { images?: { url?: unknown }[]; video?: { url?: unknown } };
  const url = kind === "image" ? out.images?.[0]?.url : out.video?.url;
  if (typeof url !== "string" || !url.startsWith("https://")) throw new MediaError("Le service n'a rien renvoyé.");
  // Le fichier vient d'une adresse externe : adresse publique seulement (redirections vérifiées), taille et type contrôlés.
  const { response } = await fetchPublicMediaResponse(url, f).catch(() => { throw new MediaError("Le fichier créé n'a pas pu être récupéré."); });
  if (!response.ok) throw new MediaError("Le fichier créé n'a pas pu être récupéré.");
  const ext = EXT[(response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase()];
  if (!ext || (kind === "image") !== ["png", "jpg", "gif"].includes(ext)) throw new MediaError("Le fichier reçu n'est pas du bon type.");
  const declared = Number(response.headers.get("content-length") ?? "");
  if (declared > MAX_FILE_BYTES) throw new MediaError("Le fichier créé est trop gros (20 Mo au plus).");
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of response.body ?? []) {
    total += (c as Uint8Array).byteLength;
    if (total > MAX_FILE_BYTES) throw new MediaError("Le fichier créé est trop gros (20 Mo au plus).");
    chunks.push(Buffer.from(c as Uint8Array));
  }
  const bytes = Buffer.concat(chunks);
  if (ext === "mp4" && bytes.subarray(4, 8).toString("latin1") !== "ftyp") throw new MediaError("Le fichier reçu n'est pas du bon type.");
  return { bytes, ext };
}

interface MediaRequest { kind: MediaKind; prompt: string; state: "ask" | "running" | "done" | "declined"; at?: string; error?: string }
const requestOf = (m: Message): MediaRequest | undefined => (m.meta as { media_request?: MediaRequest }).media_request;
const setRequest = (m: Message, r: MediaRequest): void => updateMessage(m.id, { meta: { ...m.meta, media_request: r } });
const STALE_MS = 10 * 60_000; // un serveur relancé en pleine création laisse « running » : on permet de redemander après ce délai

/** Une carte « Créer ? » existe déjà depuis le dernier message de l'utilisateur (la première réponse l'emporte). */
export const mediaAskedSinceLastUser = (conversationId: string): boolean => !!db.prepare(
  `SELECT 1 FROM messages WHERE conversation_id = ?1 AND meta LIKE '%"media_request"%'
   AND rowid > COALESCE((SELECT MAX(rowid) FROM messages WHERE conversation_id = ?1 AND role = 'user'), 0)`).get(conversationId);

/** Après accord : crée, livre dans le fil, rembourse le plafond en cas d'échec. Ne lève jamais. */
export async function runApproved(m: Message, user: string, emit: Emit, deps: MediaDeps = {}): Promise<void> {
  const req = requestOf(m)!;
  const cost = ESTIMATE_USD[req.kind];
  let delivered = false;
  try {
    const key = getSecret(KEY_ACCOUNT);
    if (!key) throw new MediaError("Aucune clé enregistrée.");
    const { bytes, ext } = await createMedia(req.kind, req.prompt, key, deps);
    const reply = insertMessage({ conversation_id: m.conversation_id, role: "assistant", author_id: "boby", author_name: "Boby", round: m.round + 100,
      content: req.kind === "image" ? "Voici votre photo." : "Voici votre vidéo.", meta: { atelier_delivery: { agent: "boby", files: 1 } } });
    try {
      await storeConversationFile(m.conversation_id, reply.id, `${req.kind === "image" ? "photo" : "video"}.${ext}`, Readable.from([bytes]));
    } catch (e) {
      db.prepare("DELETE FROM messages WHERE id = ?").run(reply.id);
      throw new MediaError(e instanceof Error && e.message.includes("plein") ? "Il n'y a plus de place pour ce fichier dans cette discussion." : "Le fichier créé n'a pas pu être enregistré.");
    }
    delivered = true; // dès ici la photo est dans le fil : plus de remboursement ni de nouvel accord, quoi qu'il arrive ensuite
    setRequest(m, { ...req, state: "done", at: new Date().toISOString() });
    insertAuditEvent("media.chat.generate", "media.gateway", { conversation_id: m.conversation_id, kind: req.kind, cost_estimate_usd: cost });
    emit({ type: "message.created", message: reply });
  } catch (e) {
    if (delivered) return;
    refundSpend(user, cost);
    setRequest(m, { ...req, state: "ask", error: e instanceof MediaError ? e.message : "La création a échoué. Réessayez dans un instant." });
  }
}

export function registerChatMediaRoutes(app: FastifyInstance, emit: Emit, deps: MediaDeps = {}): void {
  const user = (headers: Record<string, unknown>): string => (typeof headers["x-boby-user"] === "string" && headers["x-boby-user"] ? headers["x-boby-user"] : "bibi");

  app.get("/api/media-key", async () => ({ ok: true, configured: hasMediaKey() }));
  app.put("/api/media-key", async (req, reply) => {
    const key = (req.body as { key?: unknown } | null)?.key;
    if (typeof key !== "string" || !/^[\x21-\x7e]{8,300}$/.test(key.trim())) return reply.code(400).send({ ok: false, error: "Cette clé ne ressemble pas à une clé valide. Copiez-la en entier depuis fal.ai." });
    setSecret(KEY_ACCOUNT, key.trim());
    insertAuditEvent("media.key.set", "media.gateway", {}); // jamais la clé
    return { ok: true, configured: true };
  });
  app.delete("/api/media-key", async () => { deleteSecret(KEY_ACCOUNT); insertAuditEvent("media.key.removed", "media.gateway", {}); return { ok: true, configured: false }; });

  const find = (conv: string, id: string): Message | null => {
    if (!getConversation(conv)) return null;
    const row = db.prepare("SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND role IN ('assistant','judge')").get(id, conv) as (Omit<Message, "meta"> & { meta: string }) | undefined;
    return row ? { ...row, meta: JSON.parse(row.meta) as Record<string, unknown> } : null;
  };
  app.get("/api/conversations/:id/media/:messageId", async (req, reply) => {
    const p = req.params as { id: string; messageId: string };
    const m = find(p.id, p.messageId);
    const r = m && requestOf(m);
    return r ? { ok: true, state: r.state, error: r.error ?? null } : reply.code(404).send({ ok: false, error: "Demande introuvable." });
  });
  app.post("/api/conversations/:id/media/:messageId/approve", async (req, reply) => {
    const p = req.params as { id: string; messageId: string };
    const m = find(p.id, p.messageId);
    const r = m && requestOf(m);
    if (!m || !r) return reply.code(404).send({ ok: false, error: "Demande introuvable." });
    const stale = r.state === "running" && Date.now() - Date.parse(r.at ?? "") > STALE_MS;
    if (r.state !== "ask" && !stale) return reply.code(409).send({ ok: false, error: "Cette demande est déjà traitée." });
    // Refus par défaut : seul « approved » explicite lance une création payante.
    if (normalizeApprovalDecision((req.body as { decision?: unknown } | null)?.decision) !== "approved") {
      setRequest(m, { ...r, state: "declined" });
      return { ok: true, state: "declined" };
    }
    if (!hasMediaKey()) return reply.code(409).send({ ok: false, code: "no_key", error: "Ajoutez d'abord votre clé du service d'images." });
    const who = user(req.headers);
    if (!reserveSpend(who, ESTIMATE_USD[r.kind]).allow) return reply.code(402).send({ ok: false, error: "Votre plafond de dépenses du jour ou du mois pour les images est atteint." });
    if (stale) refundSpend(who, ESTIMATE_USD[r.kind]); // la réservation de la création interrompue n'a jamais été rendue
    setRequest(m, { ...r, state: "running", error: undefined, at: new Date().toISOString() });
    void runApproved(m, who, emit, deps); // la création peut durer des minutes : l'écran suit l'état
    return reply.code(202).send({ ok: true, state: "running" });
  });
}
