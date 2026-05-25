// PR-OMEGA PR-2 v0.87.0 — Catalogue modèles multimodaux mai 2026.
//
// Sources : web search "video generation models May 2026" + "image generation
// models May 2026" + Fal.ai pricing public.
//
// NE PAS inclure Sora 2/2.5 (web : "discontinué avril 2026, API septembre
// 2026"). Note brief Bibi PR-OMEGA v2.

export type MediaType = "image" | "video" | "audio";
export type Provider = "fal" | "replicate" | "direct";

export interface MediaModel {
  id: string;                   // ex: "fal.veo-3-1"
  display_name: string;
  vendor: string;               // "Google" / "Runway" / "Black Forest Labs"
  type: MediaType;
  provider: Provider;
  /** Path Fal/Replicate (ex: "fal-ai/veo3.1" pour Fal, "<owner>/<name>:<version>" pour Replicate). */
  provider_model: string;
  /** Coût indicatif. Vidéo : $/seconde. Image : $/image. */
  cost_unit: number;
  cost_unit_kind: "per_second" | "per_image";
  /** Capacités confirmées mai 2026. */
  capabilities: ("4K" | "1080p" | "720p" | "audio" | "lip-sync" | "vertical" | "physics" | "text-rendering" | "vectors" | "open-source")[];
  /** Note maturité (S/A/B-tier). */
  tier: "S" | "A" | "B";
  /** Notes courtes. */
  notes?: string;
}

const VIDEO_MODELS: MediaModel[] = [
  {
    id: "fal.veo-3-1",
    display_name: "Veo 3.1",
    vendor: "Google",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/veo3.1",
    cost_unit: 0.20,
    cost_unit_kind: "per_second",
    capabilities: ["4K", "1080p", "720p", "audio", "vertical"],
    tier: "S",
    notes: "Leader prompt adherence, native 4K, audio support.",
  },
  {
    id: "fal.runway-gen-4-5",
    display_name: "Runway Gen-4.5",
    vendor: "Runway",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/runway-gen-4.5",
    cost_unit: 0.18,
    cost_unit_kind: "per_second",
    capabilities: ["1080p", "720p"],
    tier: "S",
    notes: "#1 benchmark mai 2026, motion brushes (chez Runway).",
  },
  {
    id: "fal.kling-3-0",
    display_name: "Kling 3.0 Pro",
    vendor: "Kling",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/kling-video/v3.0/pro",
    cost_unit: 0.112,
    cost_unit_kind: "per_second",
    capabilities: ["1080p", "720p", "physics", "audio"],
    tier: "A",
    notes: "Action physics, 2min videos. Audio +50%.",
  },
  {
    id: "fal.seedance-2",
    display_name: "Seedance 2.0",
    vendor: "ByteDance",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/seedance/v2/text-to-video",
    cost_unit: 0.10,
    cost_unit_kind: "per_second",
    capabilities: ["1080p", "audio", "lip-sync"],
    tier: "A",
    notes: "Premier unifié audio-vidéo, lip-sync 8+ langues.",
  },
  {
    id: "fal.luma-ray-3",
    display_name: "Luma Ray3",
    vendor: "Luma",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/luma-dream-machine/ray-3",
    cost_unit: 0.30,
    cost_unit_kind: "per_second",
    capabilities: ["4K", "physics"],
    tier: "A",
    notes: "Hi-Fi 4K HDR, physics.",
  },
  {
    id: "fal.wan-2-6",
    display_name: "Wan 2.6",
    vendor: "Alibaba",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/wan-2.6",
    cost_unit: 0.06,
    cost_unit_kind: "per_second",
    capabilities: ["1080p", "open-source"],
    tier: "B",
    notes: "Open-source, déployable localement.",
  },
  {
    id: "fal.pika-2-5",
    display_name: "Pika 2.5",
    vendor: "Pika",
    type: "video",
    provider: "fal",
    provider_model: "fal-ai/pika-2.5",
    cost_unit: 0.05,
    cost_unit_kind: "per_second",
    capabilities: ["720p"],
    tier: "B",
    notes: "Budget viral.",
  },
];

const IMAGE_MODELS: MediaModel[] = [
  {
    id: "fal.flux-2",
    display_name: "Flux 2",
    vendor: "Black Forest Labs",
    type: "image",
    provider: "fal",
    provider_model: "fal-ai/flux-pro/v2",
    cost_unit: 0.04,
    cost_unit_kind: "per_image",
    capabilities: ["text-rendering"],
    tier: "S",
    notes: "Photoréalisme leader mai 2026.",
  },
  {
    id: "fal.imagen-4",
    display_name: "Imagen 4",
    vendor: "Google",
    type: "image",
    provider: "fal",
    provider_model: "fal-ai/imagen4",
    cost_unit: 0.04,
    cost_unit_kind: "per_image",
    capabilities: ["text-rendering"],
    tier: "S",
    notes: "Avril 2026 — S-tier photoréalisme + text rendering.",
  },
  {
    id: "direct.midjourney-v7",
    display_name: "Midjourney v7",
    vendor: "Midjourney",
    type: "image",
    provider: "direct",
    provider_model: "v7",
    cost_unit: 0.05,
    cost_unit_kind: "per_image",
    capabilities: [],
    tier: "S",
    notes: "Artistic king. API directe (Discord+API).",
  },
  {
    id: "direct.gpt-image-1-5",
    display_name: "GPT Image 1.5",
    vendor: "OpenAI",
    type: "image",
    provider: "direct",
    provider_model: "gpt-image-1.5",
    cost_unit: 0.04,
    cost_unit_kind: "per_image",
    capabilities: ["text-rendering"],
    tier: "A",
    notes: "Instruction following supérieur. DALL-E 4 a.k.a.",
  },
  {
    id: "fal.recraft-v4",
    display_name: "Recraft V4",
    vendor: "Recraft",
    type: "image",
    provider: "fal",
    provider_model: "fal-ai/recraft-v4",
    cost_unit: 0.04,
    cost_unit_kind: "per_image",
    capabilities: ["vectors"],
    tier: "A",
    notes: "Vectors + brand consistency.",
  },
  {
    id: "fal.ideogram-3",
    display_name: "Ideogram 3.0",
    vendor: "Ideogram",
    type: "image",
    provider: "fal",
    provider_model: "fal-ai/ideogram/v3",
    cost_unit: 0.04,
    cost_unit_kind: "per_image",
    capabilities: ["text-rendering"],
    tier: "A",
    notes: "Text in images leader.",
  },
  {
    id: "direct.adobe-firefly-3",
    display_name: "Adobe Firefly 3",
    vendor: "Adobe",
    type: "image",
    provider: "direct",
    provider_model: "firefly-image-v3",
    cost_unit: 0.04,
    cost_unit_kind: "per_image",
    capabilities: [],
    tier: "A",
    notes: "Commercial license safe + indemnification.",
  },
  {
    id: "fal.stable-diffusion-4",
    display_name: "Stable Diffusion 4",
    vendor: "Stability AI",
    type: "image",
    provider: "fal",
    provider_model: "fal-ai/stable-diffusion-4",
    cost_unit: 0.03,
    cost_unit_kind: "per_image",
    capabilities: ["open-source"],
    tier: "B",
    notes: "Open-source self-host.",
  },
];

const ALL: MediaModel[] = [...VIDEO_MODELS, ...IMAGE_MODELS];

export function listVideoModels(): MediaModel[] {
  return VIDEO_MODELS.slice();
}

export function listImageModels(): MediaModel[] {
  return IMAGE_MODELS.slice();
}

export function listAllModels(): MediaModel[] {
  return ALL.slice();
}

export function getModel(id: string): MediaModel | null {
  return ALL.find((m) => m.id === id) ?? null;
}
