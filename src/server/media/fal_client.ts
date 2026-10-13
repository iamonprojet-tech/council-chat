// PR-OMEGA PR-2 v0.87.0 — Client minimal Fal.ai (REST).
//
// Docs : https://fal.ai/docs/quickstart
// Endpoint submit  : POST https://queue.fal.run/{model}
// Endpoint status  : GET  https://queue.fal.run/{model}/requests/{request_id}/status
// Endpoint result  : GET  https://queue.fal.run/{model}/requests/{request_id}
//
// Auth : Key fal-key xxxxxx (Bearer). Env FAL_KEY ou FAL_API_KEY.
//
// Simulation explicite réservée à NODE_ENV=test + BOBY_MEDIA_TEST_MOCK=1.
// Sans clé hors simulation, le service refuse avant réservation ou création.

const QUEUE_BASE = "https://queue.fal.run";

function apiKey(): string | null {
  const k = process.env.FAL_KEY ?? process.env.FAL_API_KEY ?? "";
  return k.length > 0 ? k : null;
}

export function isMockMode(): boolean {
  return process.env.NODE_ENV === "test" && process.env.BOBY_MEDIA_TEST_MOCK === "1";
}

export function isProviderAvailable(): boolean { return apiKey() !== null || isMockMode(); }

export interface FalSubmitResponse {
  request_id: string;
  status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";
}

export interface FalStatusResponse {
  status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED";
  logs?: { message: string }[];
}

export interface FalResultResponse {
  /** Structure varie par modèle ; on extrait les URLs côté caller. */
  [k: string]: unknown;
}

async function falFetch(
  path: string,
  init: RequestInit,
): Promise<Response> {
  const key = apiKey();
  if (!key) {
    throw new Error("FAL_KEY/FAL_API_KEY absent (mode mock requis)");
  }
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Key ${key}`);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return fetch(`${QUEUE_BASE}${path}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(60_000),
  });
}

export async function submit(
  provider_model: string,
  payload: Record<string, unknown>,
): Promise<FalSubmitResponse> {
  if (isMockMode()) {
    return {
      request_id: `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      status: "IN_QUEUE",
    };
  }
  const res = await falFetch(`/${provider_model}`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Fal submit ${res.status}: ${txt.slice(0, 500)}`);
  }
  return (await res.json()) as FalSubmitResponse;
}

export async function status(
  provider_model: string,
  request_id: string,
): Promise<FalStatusResponse> {
  if (isMockMode()) {
    return { status: "COMPLETED" };
  }
  const res = await falFetch(
    `/${provider_model}/requests/${encodeURIComponent(request_id)}/status`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw new Error(`Fal status ${res.status}`);
  }
  return (await res.json()) as FalStatusResponse;
}

export async function result(
  provider_model: string,
  request_id: string,
): Promise<FalResultResponse> {
  if (isMockMode()) {
    // Renvoie une image mock SVG inline (1×1 transparent PNG b64 si demandé)
    // pour la pipe storage.
    return {
      images: [
        {
          url:
            "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MTIiIGhlaWdodD0iNTEyIj48cmVjdCB3aWR0aD0iNTEyIiBoZWlnaHQ9IjUxMiIgZmlsbD0iIzExMSIvPjx0ZXh0IHg9IjUwJSIgeT0iNTAlIiBmaWxsPSIjMGYwIiBmb250LXNpemU9IjI0IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5ib2J5IG1vY2sgaW1hZ2U8L3RleHQ+PC9zdmc+",
        },
      ],
      video: {
        url:
          "data:video/mp4;base64,AAAA",
      },
      mock: true,
    };
  }
  const res = await falFetch(
    `/${provider_model}/requests/${encodeURIComponent(request_id)}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw new Error(`Fal result ${res.status}`);
  }
  return (await res.json()) as FalResultResponse;
}

/** Extrait la première URL utile d'un résultat Fal selon le type. */
export function extractMediaUrl(
  type: "image" | "video" | "audio",
  payload: FalResultResponse,
): string | null {
  // Try common shapes
  if (type === "image") {
    const imgs = payload.images as unknown;
    if (Array.isArray(imgs) && imgs.length > 0) {
      const first = imgs[0] as { url?: string };
      if (typeof first?.url === "string") return first.url;
    }
    if (typeof (payload.image as { url?: string } | undefined)?.url === "string") {
      return (payload.image as { url: string }).url;
    }
  } else if (type === "video") {
    const vid = payload.video as { url?: string } | undefined;
    if (typeof vid?.url === "string") return vid.url;
    const arr = payload.videos as unknown;
    if (Array.isArray(arr) && arr.length > 0) {
      const first = arr[0] as { url?: string };
      if (typeof first?.url === "string") return first.url;
    }
  } else if (type === "audio") {
    const a = payload.audio as { url?: string } | undefined;
    if (typeof a?.url === "string") return a.url;
  }
  return null;
}
