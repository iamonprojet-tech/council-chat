// PR-PROJECTS v0.96 — Higgsfield adapter.
//
// Higgsfield = générateur vidéo IA (text-to-video / image-to-video).
// API REST simple : POST /v1/generations + GET /v1/generations/:id pour
// récupérer le résultat (async, video_url quand status=done).
//
// Pattern aligné sur tavily.ts / fal media : pas MCP, REST direct via fetch.
// HIGGSFIELD_API_KEY requis dans .env. Si absent → install_status="pending".
//
// Sécurité : pas d'interpolation shell. Timeout 60s par appel (génération
// async côté Higgsfield, le polling est responsabilité du caller en option).
// Clé jamais loggée (redactDeep est appliqué côté logger).

import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const HIGGSFIELD_URL = "https://api.higgsfield.ai/v1/generations";
const HIGGSFIELD_TIMEOUT_MS = 60_000;
const MAX_PROMPT_LEN = 2000;

interface HiggsfieldGenerateArgs {
  prompt?: unknown;
  duration_s?: unknown;       // 3 | 5 | 10 typique
  aspect_ratio?: unknown;     // "16:9" | "9:16" | "1:1"
  seed?: unknown;
  image_url?: unknown;        // optionnel : image-to-video
}

function asNumber(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

function asString(v: unknown, fallback: string): string {
  return typeof v === "string" && v.length > 0 ? v : fallback;
}

export class HiggsfieldAdapter implements ToolAdapter {
  readonly id = "higgsfield" as const;
  private apiKey: string | null = null;
  private connected = false;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.HIGGSFIELD_API_KEY;
    if (!key) {
      this.connected = false;
      return { ok: false, error: "HIGGSFIELD_API_KEY missing in environment" };
    }
    this.apiKey = key;
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "higgsfield.generate_video",
        description: "Génération de vidéo (texte→vidéo ou image→vidéo) via Higgsfield",
        requiredScopes: ["media:create"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "higgsfield.generate_video") {
      return { ok: false, error: `unknown tool "${tool}" for higgsfield adapter` };
    }
    if (!this.connected || !this.apiKey) {
      return { ok: false, error: "higgsfield adapter not connected" };
    }
    const a = args as HiggsfieldGenerateArgs;
    if (typeof a.prompt !== "string" || a.prompt.length === 0) {
      return { ok: false, error: "prompt (string) requis" };
    }
    if (a.prompt.length > MAX_PROMPT_LEN) {
      return { ok: false, error: `prompt > ${MAX_PROMPT_LEN} chars` };
    }
    const body: Record<string, unknown> = {
      prompt: a.prompt,
      duration_s: asNumber(a.duration_s, 5, 1, 15),
      aspect_ratio: asString(a.aspect_ratio, "16:9"),
    };
    if (typeof a.seed === "number") body.seed = a.seed;
    if (typeof a.image_url === "string") body.image_url = a.image_url;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HIGGSFIELD_TIMEOUT_MS);
    try {
      const res = await fetch(HIGGSFIELD_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return { ok: false, error: `higgsfield HTTP ${res.status}: ${txt.slice(0, 300)}` };
      }
      const data = (await res.json()) as Record<string, unknown>;
      return { ok: true, data };
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `higgsfield fetch failed: ${msg.slice(0, 200)}` };
    }
  }
}
