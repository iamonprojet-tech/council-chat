// P0 « runner sandboxé » — Gateway d'injection d'auth Anthropic.
//
// But : permettre à un claude CLI tournant DANS le sandbox de joindre l'API
// Anthropic SANS jamais voir le credential réel. Le container reçoit seulement
// `ANTHROPIC_BASE_URL=http://<gateway>` + une clé factice + un token run-scopé ;
// ce gateway (tenu par boby, hors du container) remplace l'auth par la VRAIE
// clé et relaie vers api.anthropic.com.
//
// Garde-fous :
//   - upstream FIGÉ sur api.anthropic.com en HTTPS (jamais un proxy ouvert ;
//     l'override http n'est permis que pour un host de TEST, pas l'upstream réel) ;
//   - seules les routes `/v1/...` passent (sinon 403) ;
//   - token run-scopé obligatoire à l'entrée prod (sinon refus = pas d'open-relay) ;
//     comparé en temps constant (timingSafeEqual) ;
//   - l'auth cliente + les en-têtes hop-by-hop (RFC 7230) sont STRIPPÉS ;
//   - en-têtes de réponse sensibles (set-cookie, toute auth) filtrés au retour ;
//   - la clé n'est JAMAIS loggée (on ne logge que method + path tronqué + status) ;
//   - timeout dur ; corps streamés (SSE compatible).

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

const UPSTREAM_HOST = "api.anthropic.com";
const ALLOWED_PATH = /^\/v1\//;
const ANTHROPIC_VERSION = "2023-06-01";

// Auth cliente + hop-by-hop (RFC 7230 §6.1) : retirés avant relai pour que le
// cadrage et l'auth soient possédés uniquement par le gateway.
const STRIP_REQUEST_HEADERS = new Set([
  "x-api-key",
  "authorization",
  "proxy-authorization",
  "x-boby-gateway-token", // interne au gateway, ne fuit pas vers l'upstream
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
  // NB : on NE strippe PAS content-length. Le corps est relayé verbatim (req.pipe),
  // donc le content-length du client est exact ; le retirer forcerait du chunked,
  // qu'Anthropic peut rejeter (500) sur un gros corps (system prompt + tools de claude).
]);

// En-têtes de réponse jamais relayés au container (défense-en-profondeur).
const STRIP_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "x-api-key",
  "authorization",
  "proxy-authenticate",
]);

export interface AuthGatewayOptions {
  /** Vraie clé Anthropic injectée vers l'upstream. Obligatoire et non vide. */
  apiKey: string;
  /**
   * Token run-scopé (défense-en-profondeur). Si fourni, le client DOIT envoyer
   * `x-boby-gateway-token: <runToken>` sinon 401. Empêche un relais ouvert même
   * si l'isolation réseau du sandbox échoue. Comparé en temps constant.
   */
  runToken?: string;
  /** Override upstream (TESTS uniquement). Défaut : api.anthropic.com. */
  upstreamHost?: string;
  /** Port upstream (TESTS). Défaut : 443 (https). */
  upstreamPort?: number;
  /** Forcer http au lieu de https vers l'upstream (TESTS local uniquement). */
  upstreamInsecureHttp?: boolean;
  /** Timeout d'une requête relayée (ms). Défaut 10 min (runs longs). */
  timeoutMs?: number;
  /**
   * Quota run-scopé : nombre MAX de requêtes relayées sur la durée de vie du
   * gateway (le gateway est per-run). Au-delà → 429. 0/undefined = illimité.
   * Borne l'abus de coût Anthropic depuis la cage même sans egress direct.
   */
  maxRequests?: number;
  /**
   * Nb de retries sur un 500/529 transitoire d'Anthropic (api_error / overloaded),
   * ou sur une erreur réseau. Le corps est bufferisé puis REJOUÉ. Défaut 2.
   * Anthropic est notoirement flaky (sa doc dit « 500 = transitoire, réessayer »).
   */
  maxRetries?: number;
  /** Cap mémoire du corps bufferisé pour permettre le retry (413 au-delà). Défaut 50 MiB. */
  maxBodyBytes?: number;
  /** Délai de base entre retries (ms, linéaire ×attempt). Défaut 500. */
  retryDelayMs?: number;
  /** Hook de log (method, path, status) — JAMAIS d'en-têtes/secret. */
  onLog?: (line: { method: string; path: string; status: number }) => void;
}

/** Égalité en temps constant pour une valeur d'en-tête (string | string[] | undefined). */
function tokenMatches(provided: string | string[] | undefined, expected: string): boolean {
  if (typeof provided !== "string") return false; // en-tête absent ou dupliqué → refus
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Construit (sans démarrer) le serveur HTTP du gateway. Appeler `.listen()`.
 * Lève si `apiKey` est vide, ou si on tente d'envoyer la vraie clé en clair
 * (http) vers l'upstream réel Anthropic.
 */
export function createAuthGateway(opts: AuthGatewayOptions): Server {
  if (!opts.apiKey || opts.apiKey.trim() === "") {
    throw new Error("auth_gateway: apiKey manquante — refus de démarrer sans credential.");
  }
  const apiKey = opts.apiKey;
  const upstreamHost = opts.upstreamHost ?? UPSTREAM_HOST;
  const upstreamPort = opts.upstreamPort ?? 443;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const maxRequests = opts.maxRequests ?? 0;
  const maxRetries = opts.maxRetries ?? 2;
  // 16 MiB : large pour un prompt claude (system + tools), borné pour le sidecar
  // 128m (le buffer + Buffer.concat doublent transitoirement — audit Codex P2).
  const maxBodyBytes = opts.maxBodyBytes ?? 16 * 1024 * 1024;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const RETRYABLE_STATUS = new Set([500, 529]);
  let requestCount = 0;
  // Footgun guard : jamais la vraie clé en HTTP clair vers l'upstream Anthropic.
  if (opts.upstreamInsecureHttp && upstreamHost === UPSTREAM_HOST) {
    throw new Error("auth_gateway: upstreamInsecureHttp interdit vers api.anthropic.com (clé en clair).");
  }

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const rawPath = req.url ?? "/";
    const logPath = rawPath.split("?")[0].slice(0, 120); // tronqué + sans query (hygiène log)

    // Auth run-scopée. Le claude CLI n'envoie pas de header custom : il envoie sa
    // clé via `x-api-key`. Le container reçoit donc ANTHROPIC_API_KEY=<runToken>
    // (secret sans valeur hors du run). On accepte ce token via x-api-key OU via
    // l'en-tête dédié x-boby-gateway-token ; sinon 401. Comparaison temps constant.
    if (
      opts.runToken &&
      !tokenMatches(req.headers["x-boby-gateway-token"], opts.runToken) &&
      !tokenMatches(req.headers["x-api-key"], opts.runToken)
    ) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "gateway: token run absent ou invalide." }));
      opts.onLog?.({ method, path: logPath, status: 401 });
      return;
    }

    if (!ALLOWED_PATH.test(rawPath)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "gateway: seules les routes /v1/* sont autorisées." }));
      opts.onLog?.({ method, path: logPath, status: 403 });
      return;
    }

    // Quota run-scopé : borne le nombre de requêtes relayées sur la vie du gateway.
    if (maxRequests > 0 && requestCount >= maxRequests) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "gateway: quota run dépassé." }));
      opts.onLog?.({ method, path: logPath, status: 429 });
      return;
    }
    requestCount++;

    // En-têtes relayés : copie du client SAUF auth/hop-by-hop, puis injection de
    // la vraie clé + la version. La clé factice du client est écrasée.
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (STRIP_REQUEST_HEADERS.has(k.toLowerCase())) continue;
      headers[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    headers["x-api-key"] = apiKey;
    if (!headers["anthropic-version"]) headers["anthropic-version"] = ANTHROPIC_VERSION;

    // Rejet EARLY sur Content-Length annoncé > cap : on ne bufferise même pas
    // (anti-DoS mémoire, audit Codex P2). Le check streamé ci-dessous couvre le
    // cas sans content-length (chunked).
    const reject413 = (): void => {
      if (res.headersSent) return;
      // Connection: close → node ferme le socket après la réponse, le reste du corps
      // non lu est jeté sans qu'on bufferise (plus sûr qu'un req.destroy() qui peut
      // tronquer la réponse 413 en course).
      res.writeHead(413, { "content-type": "application/json", "connection": "close" });
      res.end(JSON.stringify({ error: "gateway: corps de requête trop volumineux." }));
      opts.onLog?.({ method, path: logPath, status: 413 });
    };
    const declaredLen = Number(req.headers["content-length"] || 0);
    if (Number.isFinite(declaredLen) && declaredLen > maxBodyBytes) {
      reject413();
      return;
    }

    // Buffer du corps : gardé en mémoire (capé) pour pouvoir REJOUER la requête sur
    // un 500/529 transitoire d'Anthropic (retry).
    const chunks: Buffer[] = [];
    let bodySize = 0;
    let aborted = false;
    req.on("data", (c: Buffer) => {
      if (aborted) return;
      bodySize += c.length;
      if (bodySize > maxBodyBytes) {
        // Dépassement en cours de stream (pas de content-length) : on arrête de
        // bufferiser (mémoire bornée) + 413 + Connection: close.
        aborted = true;
        chunks.length = 0; // libère le buffer accumulé
        reject413();
        return;
      }
      chunks.push(c);
    });
    req.on("error", () => { /* client a coupé : on laisse le forward gérer */ });
    req.on("end", () => {
      if (aborted) return;
      const body = Buffer.concat(chunks);
      const doRequest = opts.upstreamInsecureHttp ? httpRequest : httpsRequest;

      const attempt = (n: number): void => {
        // Le client a déjà abandonné (fermé/aborté) → on n'appelle plus l'upstream
        // (sinon des retries partent après le départ du client — audit Codex P3).
        if (res.writableEnded || res.destroyed) return;
        const upstreamReq = doRequest(
          { host: upstreamHost, port: upstreamPort, method, path: rawPath, headers, agent: false },
          (upstreamRes) => {
            const status = upstreamRes.statusCode ?? 502;
            // Retry sur un transitoire Anthropic (500/529). Rejoue AUSSI les POST :
            // intentionnel — Anthropic documente le 500 comme transitoire (« retry »)
            // et ses propres SDK rejouent /v1/messages sur 5xx (génération sans état
            // persistant ; un doublon ne coûte que des tokens). Borné par maxRetries
            // ET par le quota run (maxRequests). Audit Codex P2 : tradeoff assumé.
            if (RETRYABLE_STATUS.has(status) && n < maxRetries) {
              upstreamRes.resume(); // draine la réponse à jeter
              setTimeout(() => attempt(n + 1), retryDelayMs * (n + 1));
              return;
            }
            const safeHeaders: Record<string, string | string[]> = {};
            for (const [k, v] of Object.entries(upstreamRes.headers)) {
              if (v === undefined) continue;
              if (STRIP_RESPONSE_HEADERS.has(k.toLowerCase())) continue;
              safeHeaders[k] = v;
            }
            res.writeHead(status, safeHeaders);
            upstreamRes.pipe(res);
            opts.onLog?.({ method, path: logPath, status });
          },
        );
        upstreamReq.setTimeout(timeoutMs, () => upstreamReq.destroy(new Error("upstream timeout")));
        upstreamReq.on("error", () => {
          // Erreur réseau = aussi transitoire : retry tant qu'il reste des essais
          // (rien n'a encore été écrit au client à ce stade).
          if (n < maxRetries && !res.headersSent) {
            setTimeout(() => attempt(n + 1), retryDelayMs * (n + 1));
            return;
          }
          if (!res.headersSent) {
            res.writeHead(502, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "gateway: upstream injoignable." }));
          } else {
            res.destroy();
          }
          opts.onLog?.({ method, path: logPath, status: 502 });
        });
        upstreamReq.end(body);
      };
      attempt(0);
    });
  });
}

/** Lit la clé depuis un FICHIER (préféré : invisible de `docker inspect`) sinon l'env. */
function readApiKeyFromEnv(env: NodeJS.ProcessEnv): string {
  const file = env.ANTHROPIC_API_KEY_FILE;
  if (file) {
    try {
      return readFileSync(file, "utf8").trim();
    } catch (e) {
      throw new Error(`auth_gateway: lecture ANTHROPIC_API_KEY_FILE échouée: ${(e as Error).message}`);
    }
  }
  return env.ANTHROPIC_API_KEY ?? "";
}

/**
 * Point d'entrée CLI/sidecar prod. EXIGE la clé (via ANTHROPIC_API_KEY_FILE —
 * préféré, hors `docker inspect` — ou ANTHROPIC_API_KEY) ET BOBY_AUTH_GATEWAY_TOKEN
 * (fail-closed : pas de relais ouvert par oubli). Port via BOBY_AUTH_GATEWAY_PORT
 * (défaut 8791), écoute BOBY_AUTH_GATEWAY_HOST (défaut 127.0.0.1), quota via
 * BOBY_AUTH_GATEWAY_MAX_REQUESTS. NE logge jamais la clé.
 */
export function startAuthGatewayFromEnv(env: NodeJS.ProcessEnv = process.env): Server {
  const apiKey = readApiKeyFromEnv(env);
  const runToken = env.BOBY_AUTH_GATEWAY_TOKEN ?? "";
  if (runToken.trim() === "") {
    throw new Error("auth_gateway: BOBY_AUTH_GATEWAY_TOKEN requis (refus d'un relais sans token).");
  }
  const port = Number(env.BOBY_AUTH_GATEWAY_PORT || 8791);
  const host = env.BOBY_AUTH_GATEWAY_HOST || "127.0.0.1";
  const maxRequests = Number(env.BOBY_AUTH_GATEWAY_MAX_REQUESTS || 0);
  const server = createAuthGateway({
    apiKey,
    runToken,
    maxRequests,
    onLog: ({ method, path, status }) =>
      // eslint-disable-next-line no-console
      console.log(JSON.stringify({ kind: "auth_gateway", method, path, status })),
  });
  server.listen(port, host);
  return server;
}
