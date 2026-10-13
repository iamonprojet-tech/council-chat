// PR-OMEGA PR-2 v0.87.0 — Service de génération multimodal.
//
// Flow :
//   1. checkBudget(user, cost_estimate)
//   2. insertRow(status=queued)
//   3. submit via provider (Fal en priorité)
//   4. poll status (timeout 5min)
//   5. fetch result → extract URL → downloadAndStore
//   6. recordSpend + insert audit
//   7. update row status=done | failed

import { randomUUID } from "node:crypto";
import { db, insertAuditEvent } from "../db.ts";
import {
  getModel,
  type MediaModel,
  type MediaType,
} from "./catalog.ts";
import { reserveSpend, refundSpend } from "./budget.ts";
import {
  submit,
  status as falStatus,
  result as falResult,
  extractMediaUrl,
  isMockMode,
  isProviderAvailable,
} from "./fal_client.ts";
import { downloadAndStore } from "./storage.ts";

export interface GenerateInput {
  user_id: string;
  model_id: string;
  prompt: string;
  negative_prompt?: string;
  duration_s?: number;
  resolution?: string;
  aspect_ratio?: string;
  seed?: number;
}

export interface GenerationRow {
  id: string;
  user_id: string;
  tool_id: string;
  media_type: MediaType;
  prompt: string;
  negative_prompt: string | null;
  duration_s: number | null;
  resolution: string | null;
  aspect_ratio: string | null;
  seed: number | null;
  provider: string;
  provider_request_id: string | null;
  status: "queued" | "running" | "done" | "failed" | "simulated";
  output_path: string | null;
  thumbnail_path: string | null;
  cost_usd: number;
  error: string | null;
  meta: Record<string, unknown>;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface DbRow {
  id: string;
  user_id: string;
  tool_id: string;
  media_type: string;
  prompt: string;
  negative_prompt: string | null;
  duration_s: number | null;
  resolution: string | null;
  aspect_ratio: string | null;
  seed: number | null;
  provider: string;
  provider_request_id: string | null;
  status: string;
  output_path: string | null;
  thumbnail_path: string | null;
  cost_usd: number;
  error: string | null;
  meta: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function rowToGen(r: DbRow): GenerationRow {
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(r.meta);
    if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
  } catch {
    /* corrupted meta */
  }
  const media_type: MediaType =
    r.media_type === "video" || r.media_type === "audio" ? r.media_type : "image";
  const status: GenerationRow["status"] =
    r.status === "running" || r.status === "done" || r.status === "failed" || r.status === "simulated"
      ? r.status
      : "queued";
  return {
    id: r.id,
    user_id: r.user_id,
    tool_id: r.tool_id,
    media_type,
    prompt: r.prompt,
    negative_prompt: r.negative_prompt,
    duration_s: r.duration_s,
    resolution: r.resolution,
    aspect_ratio: r.aspect_ratio,
    seed: r.seed,
    provider: r.provider,
    provider_request_id: r.provider_request_id,
    status,
    output_path: r.output_path,
    thumbnail_path: r.thumbnail_path,
    cost_usd: r.cost_usd,
    error: r.error,
    meta,
    created_at: r.created_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
  };
}

function estimateCost(model: MediaModel, duration_s?: number): number {
  if (model.cost_unit_kind === "per_second") {
    const d = typeof duration_s === "number" && duration_s > 0 ? duration_s : 5;
    return model.cost_unit * d;
  }
  return model.cost_unit;
}

export function getGeneration(id: string): GenerationRow | null {
  const row = db
    .prepare("SELECT * FROM media_generations WHERE id=?")
    .get(id) as unknown as DbRow | undefined;
  return row ? rowToGen(row) : null;
}

export function listGenerations(user_id: string, limit = 50): GenerationRow[] {
  const rows = db
    .prepare(
      "SELECT * FROM media_generations WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
    )
    .all(user_id, Math.max(1, Math.min(500, limit))) as unknown as DbRow[];
  return rows.map(rowToGen);
}

/**
 * Lance une génération. Retourne immédiatement la row (status=queued).
 * Le polling de complétion se fait en arrière-plan ; le caller peut
 * fetcher /api/media/:id pour voir l'avancement.
 */
export async function generate(input: GenerateInput): Promise<GenerationRow> {
  const model = getModel(input.model_id);
  if (!model) throw new Error(`unknown model: ${input.model_id}`);

  if (model.provider !== "fal" || !isProviderAvailable()) throw new Error("provider unavailable: configurez le fournisseur média avant de générer.");
  const simulated = isMockMode();
  const cost_est = simulated ? 0 : estimateCost(model, input.duration_s);
  // RÉSERVATION ATOMIQUE (fix audit TOCTOU) : on débite le coût AVANT de lancer
  // le pipeline (sinon N requêtes concurrentes passaient toutes le cap puisque
  // recordSpend n'arrivait qu'après plusieurs minutes). Refund si échec (infra).
  const check = reserveSpend(input.user_id, cost_est);
  if (!check.allow) {
    throw new Error(`budget: ${check.reason}`);
  }

  // Tout ce qui suit la réservation doit rembourser en cas d'échec AVANT
  // l'armement du pipeline (cross-review HIGH : un throw sur l'INSERT ou l'audit
  // fuyait sinon le budget réservé). Une fois le pipeline armé, son `.finally`
  // possède le refund → on capture la row AVANT d'armer pour ne pas rembourser
  // deux fois.
  try {
    const id = randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO media_generations
         (id, user_id, tool_id, media_type, prompt, negative_prompt, duration_s, resolution,
          aspect_ratio, seed, provider, provider_request_id, status, output_path, thumbnail_path,
          cost_usd, error, meta, created_at, started_at, finished_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      input.user_id,
      model.id,
      model.type,
      input.prompt,
      input.negative_prompt ?? null,
      input.duration_s ?? null,
      input.resolution ?? null,
      input.aspect_ratio ?? null,
      input.seed ?? null,
      model.provider,
      null,
      "queued",
      null,
      null,
      cost_est,
      null,
      JSON.stringify({ model_version: model.provider_model, vendor: model.vendor, simulation: simulated }),
      now,
      null,
      null,
    );

    insertAuditEvent("media.generate.request", "media.gateway", {
      id,
      user_id: input.user_id,
      model_id: model.id,
      media_type: model.type,
      cost_estimate_usd: cost_est,
    });

    const row = getGeneration(id)!; // capturé AVANT l'armement (anti double-refund)

    if (simulated) {
      db.prepare("UPDATE media_generations SET status='simulated', finished_at=? WHERE id=?").run(now, id);
      insertAuditEvent("media.generate.simulated", "media.gateway", { id, user_id: input.user_id, cost_usd: 0 });
      return getGeneration(id)!;
    }

    // Lance le pipeline en arrière-plan ; on ne bloque pas la requête HTTP.
    // (Un crash worker laissera la row "queued" → marquée "failed" après
    // timeout watcher implémentable dans une PR suivante.)
    runPipeline(id, model, input)
      .catch((err: unknown) => {
        db.prepare(
          "UPDATE media_generations SET status='failed', error=?, finished_at=? WHERE id=?",
        ).run((err as Error).message ?? "unknown", new Date().toISOString(), id);
      })
      .finally(() => {
        // Refund de la réservation si la génération n'a pas abouti (modèle "facture
        // au succès" préservé). Couvre tous les échecs (returns internes + throws).
        const g = getGeneration(id);
        if (!g || g.status !== "done") refundSpend(input.user_id, cost_est);
      });

    return row;
  } catch (err) {
    // Échec synchrone AVANT l'armement du pipeline (INSERT / audit) : le `.finally`
    // n'a pas été câblé → on rembourse ici la réservation, puis on propage.
    refundSpend(input.user_id, cost_est);
    throw err;
  }
}

async function runPipeline(
  id: string,
  model: MediaModel,
  input: GenerateInput,
): Promise<void> {
  db.prepare("UPDATE media_generations SET status='running', started_at=? WHERE id=?").run(
    new Date().toISOString(),
    id,
  );

  if (model.provider !== "fal") {
    // Pour la nuit, seul Fal est branché. Direct providers (Midjourney,
    // GPT Image, Firefly) sont en TODO PR ultérieure.
    db.prepare(
      "UPDATE media_generations SET status='failed', error=?, finished_at=? WHERE id=?",
    ).run(
      `provider "${model.provider}" pas encore implémenté en PR-2`,
      new Date().toISOString(),
      id,
    );
    return;
  }

  // Submit
  const payload: Record<string, unknown> = { prompt: input.prompt };
  if (input.negative_prompt) payload.negative_prompt = input.negative_prompt;
  if (input.duration_s) payload.duration = input.duration_s;
  if (input.aspect_ratio) payload.aspect_ratio = input.aspect_ratio;
  if (input.seed) payload.seed = input.seed;
  if (input.resolution) payload.resolution = input.resolution;

  const submitted = await submit(model.provider_model, payload);
  db.prepare(
    "UPDATE media_generations SET provider_request_id=? WHERE id=?",
  ).run(submitted.request_id, id);

  // Poll
  const deadline = Date.now() + 5 * 60_000;
  type PollStatus = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED";
  let final: PollStatus = submitted.status;
  while (Date.now() < deadline && final !== "COMPLETED" && final !== "FAILED" && !isMockMode()) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = await falStatus(model.provider_model, submitted.request_id);
    final = s.status;
  }

  if (final === "FAILED") {
    db.prepare(
      "UPDATE media_generations SET status='failed', error=?, finished_at=? WHERE id=?",
    ).run("provider FAILED", new Date().toISOString(), id);
    return;
  }
  if (final !== "COMPLETED" && !isMockMode()) {
    db.prepare(
      "UPDATE media_generations SET status='failed', error=?, finished_at=? WHERE id=?",
    ).run("timeout 5min", new Date().toISOString(), id);
    return;
  }

  const r = await falResult(model.provider_model, submitted.request_id);
  const url = extractMediaUrl(model.type, r);
  if (!url) {
    db.prepare(
      "UPDATE media_generations SET status='failed', error=?, finished_at=? WHERE id=?",
    ).run("no media URL in result", new Date().toISOString(), id);
    return;
  }

  // En mock mode, on évite le download HTTP réel d'une URL data:
  let output_path: string | null = null;
  if (/^https?:\/\//.test(url)) {
    try {
      const stored = await downloadAndStore(id, model.type, url);
      output_path = stored.path;
    } catch (err) {
      db.prepare(
        "UPDATE media_generations SET status='failed', error=?, finished_at=? WHERE id=?",
      ).run(`download failed: ${(err as Error).message}`, new Date().toISOString(), id);
      return;
    }
  } else {
    throw new Error("invalid media URL: no downloadable artifact");
  }

  const cost_est = estimateCost(model, input.duration_s);
  // Coût déjà RÉSERVÉ atomiquement à l'entrée (generate → reserveSpend). On ne
  // re-débite plus ici (sinon double comptage) ; le succès "valide" la réservation.
  insertAuditEvent("media.generate.success", "media.gateway", {
    id,
    user_id: input.user_id,
    model_id: model.id,
    cost_usd: cost_est,
  });

  db.prepare(
    "UPDATE media_generations SET status='done', output_path=?, finished_at=? WHERE id=?",
  ).run(output_path, new Date().toISOString(), id);
}

export function _resetForTest(): void {
  db.exec("DELETE FROM media_generations");
}
