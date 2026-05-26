// PR-V100 Module 2 — Service worker MV3 boby-bridge.
//
// Rôles :
//   1. OAuth client (PKCE S256) avec boby Authorization Server
//   2. Persistance tokens dans chrome.storage.local (chiffrement Web Crypto)
//   3. WebSocket vers wss://myboby.org/api/extension/ws (Bearer token)
//   4. Dispatch des commandes boby → content.js sur tab approprié
//   5. Aggregation des consentements (via side panel) et envoi des réponses
//
// Sécurité :
//   - Token jamais loggé en clair (logs masqués)
//   - WebSocket auto-reconnect avec backoff exp
//   - Tokens refresh auto avant expiration (5 min de marge)
//   - Bibi peut révoquer depuis le side panel → DELETE token + close WS

const BOBY_BASE_URL = "https://myboby.org";
// PR-V100 — Pivot SSE : Cloudflare Tunnel + HTTP/2 ne route pas le WS
// upgrade (404 en HTTP/2, 101 en HTTP/1.1 seulement). On utilise un
// long-poll text/event-stream qui passe nativement via CF. Sens unique
// server → extension via SSE ; replies extension via POST /response.
const SSE_URL = "https://myboby.org/api/extension/sse";
const RESPONSE_URL = "https://myboby.org/api/extension/response";
const STORAGE_KEY_CLIENT = "boby_oauth_client";
const STORAGE_KEY_TOKENS = "boby_oauth_tokens";
const STORAGE_KEY_PENDING_AUTH = "boby_pending_auth";
const ACCESS_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min avant expiration

// ============================================================
// PKCE helpers
// ============================================================

function base64UrlEncode(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function generatePKCE() {
  const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64UrlEncode(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  return { verifier, challenge };
}

function randomState() {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

// ============================================================
// Storage (encrypted)
// ============================================================

async function getKey() {
  // Clé dérivée de l'extension ID (stable). Pas du vrai zero-trust mais
  // empêche le simple `chrome.storage.local.get` de retourner du clair.
  const id = chrome.runtime.id;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("boby-" + id));
  return crypto.subtle.importKey("raw", buf, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptJson(obj) {
  const key = await getKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(obj)),
  );
  return {
    iv: base64UrlEncode(iv),
    ct: base64UrlEncode(ciphertext),
  };
}

async function decryptJson({ iv, ct }) {
  const key = await getKey();
  const ivBuf = Uint8Array.from(atob(iv.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const ctBuf = Uint8Array.from(atob(ct.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ivBuf }, key, ctBuf);
  return JSON.parse(new TextDecoder().decode(decrypted));
}

async function saveTokens(tokens) {
  const enc = await encryptJson(tokens);
  await chrome.storage.local.set({ [STORAGE_KEY_TOKENS]: enc });
}

async function loadTokens() {
  const data = await chrome.storage.local.get(STORAGE_KEY_TOKENS);
  if (!data[STORAGE_KEY_TOKENS]) return null;
  try {
    return await decryptJson(data[STORAGE_KEY_TOKENS]);
  } catch (e) {
    console.error("[boby] decrypt tokens failed:", e.message);
    return null;
  }
}

async function clearTokens() {
  await chrome.storage.local.remove(STORAGE_KEY_TOKENS);
}

// ============================================================
// OAuth flow
// ============================================================

async function registerClient() {
  const redirect_uri = chrome.identity.getRedirectURL("oauth-callback");
  const r = await fetch(`${BOBY_BASE_URL}/api/oauth/extension/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "boby-bridge", redirect_uri }),
    credentials: "include",
  });
  const data = await r.json();
  if (!data.ok) throw new Error(data.error || "register failed");
  await chrome.storage.local.set({
    [STORAGE_KEY_CLIENT]: { client_id: data.client_id, redirect_uri },
  });
  return data.client_id;
}

async function startAuthFlow(scopes) {
  const stored = await chrome.storage.local.get(STORAGE_KEY_CLIENT);
  let client = stored[STORAGE_KEY_CLIENT];
  if (!client) {
    const client_id = await registerClient();
    const fresh = await chrome.storage.local.get(STORAGE_KEY_CLIENT);
    client = fresh[STORAGE_KEY_CLIENT];
    if (!client) throw new Error("client registration didn't persist");
  }
  const { verifier, challenge } = await generatePKCE();
  const state = randomState();
  // Sauvegarde pour récupération dans le callback
  await chrome.storage.local.set({
    [STORAGE_KEY_PENDING_AUTH]: { verifier, state, client_id: client.client_id },
  });
  const url = new URL(`${BOBY_BASE_URL}/api/oauth/extension/authorize`);
  url.searchParams.set("client_id", client.client_id);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  // chrome.identity.launchWebAuthFlow gère le redirect chrome-extension://
  const redirectUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true }, (resp) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!resp) return reject(new Error("no redirect url"));
      resolve(resp);
    });
  });
  const cbUrl = new URL(redirectUrl);
  const code = cbUrl.searchParams.get("code");
  const returnedState = cbUrl.searchParams.get("state");
  const error = cbUrl.searchParams.get("error");
  if (error) throw new Error(`oauth: ${error}`);
  if (!code) throw new Error("no code in callback");
  if (returnedState !== state) throw new Error("state mismatch (csrf?)");
  // Exchange code → tokens
  const tokenResp = await fetch(`${BOBY_BASE_URL}/api/oauth/extension/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
    }),
  });
  const tokens = await tokenResp.json();
  if (!tokens.ok) throw new Error(tokens.error || "token exchange failed");
  await saveTokens({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    scope: tokens.scope,
    issued_at: Date.now(),
    expires_at: Date.now() + tokens.expires_in * 1000,
  });
  await chrome.storage.local.remove(STORAGE_KEY_PENDING_AUTH);
  console.log("[boby] paired successfully");
  ensureWebSocket();
  return tokens.scope;
}

async function refreshTokensIfNeeded() {
  const tokens = await loadTokens();
  if (!tokens) return null;
  if (Date.now() < tokens.expires_at - ACCESS_TOKEN_REFRESH_MARGIN_MS) {
    return tokens; // encore valide
  }
  // Refresh
  const r = await fetch(`${BOBY_BASE_URL}/api/oauth/extension/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    }),
  });
  const data = await r.json();
  if (!data.ok) {
    console.error("[boby] refresh failed, need re-pairing");
    await clearTokens();
    return null;
  }
  const updated = {
    ...tokens,
    access_token: data.access_token,
    issued_at: Date.now(),
    expires_at: Date.now() + data.expires_in * 1000,
  };
  await saveTokens(updated);
  return updated;
}

async function revokeTokens() {
  const tokens = await loadTokens();
  if (!tokens) return;
  try {
    await fetch(`${BOBY_BASE_URL}/api/oauth/extension/revoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: tokens.refresh_token }),
    });
  } catch (e) {
    console.error("[boby] revoke API failed:", e.message);
  }
  await clearTokens();
  if (sseAbortController) {
    sseAbortController.abort();
    sseAbortController = null;
  }
  lastAccessTokenUsed = null;
}

// ============================================================
// SSE vers boby (canal server → extension)
// ============================================================

let sseAbortController = null;
let sseReconnectMs = 1000;
let lastAccessTokenUsed = null;
const SSE_RECONNECT_MAX_MS = 60_000;

async function ensureWebSocket() {
  // Naming gardé pour minimiser le diff ; en réalité c'est SSE maintenant.
  if (sseAbortController && !sseAbortController.signal.aborted) {
    return; // déjà en cours
  }
  const tokens = await refreshTokensIfNeeded();
  if (!tokens) {
    console.log("[boby] no tokens, SSE not opened");
    return;
  }
  lastAccessTokenUsed = tokens.access_token;
  sseAbortController = new AbortController();
  const url = `${SSE_URL}?token=${encodeURIComponent(tokens.access_token)}`;
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal: sseAbortController.signal,
    });
    if (!resp.ok) {
      console.error(`[boby] SSE HTTP ${resp.status}`);
      if (resp.status === 401) {
        await clearTokens();
        sseAbortController = null;
        return;
      }
      throw new Error(`SSE HTTP ${resp.status}`);
    }
    console.log("[boby] SSE connected");
    sseReconnectMs = 1000;
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const ev of events) {
        const lines = ev.split("\n");
        const dataLines = lines
          .filter((l) => l.startsWith("data: "))
          .map((l) => l.slice(6));
        if (dataLines.length === 0) continue; // heartbeat ou comment
        try {
          const msg = JSON.parse(dataLines.join("\n"));
          handleBobyCommand(msg);
        } catch (e) {
          console.error("[boby] SSE parse error:", e.message);
        }
      }
    }
    console.log("[boby] SSE stream ended");
  } catch (e) {
    if (e.name === "AbortError") return;
    console.error("[boby] SSE error:", e.message);
  } finally {
    sseAbortController = null;
  }
  // Reconnect avec backoff exp
  setTimeout(() => ensureWebSocket(), sseReconnectMs);
  sseReconnectMs = Math.min(sseReconnectMs * 2, SSE_RECONNECT_MAX_MS);
}

async function sendWS(payload) {
  // Envoi via POST (le sens ext → server). Nom gardé pour minimiser diff.
  if (!lastAccessTokenUsed) {
    const tokens = await loadTokens();
    if (!tokens) return;
    lastAccessTokenUsed = tokens.access_token;
  }
  try {
    await fetch(RESPONSE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${lastAccessTokenUsed}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    console.error("[boby] response POST error:", e.message);
  }
}

// ============================================================
// Dispatch commande boby
// ============================================================

async function handleBobyCommand(msg) {
  // msg = { id, action, site, params, reason }
  // action ∈ {dom.read, dom.click, dom.fill}
  // Réponse : { id, ok, data?, error? }
  const consent = await requestConsent(msg);
  if (!consent.granted) {
    sendWS({ id: msg.id, ok: false, error: "user_denied" });
    return;
  }
  try {
    const tab = await findOrFocusTab(msg.site);
    if (!tab) throw new Error(`no tab matching ${msg.site}`);
    const result = await executeOnTab(tab.id, msg.action, msg.params);
    sendWS({ id: msg.id, ok: true, data: result });
  } catch (err) {
    sendWS({ id: msg.id, ok: false, error: err.message });
  }
}

const consentMemory = new Map(); // key: site:action, value: expiry timestamp

async function requestConsent(msg) {
  const key = `${msg.site}:${msg.action}`;
  const cached = consentMemory.get(key);
  if (cached && cached > Date.now()) {
    return { granted: true, source: "cached" };
  }
  // Audit Gemini P1.3 / Codex P2.5 — timeout 30s pour éviter de pendre
  // indéfiniment si l'utilisateur n'ouvre pas le side panel ou ne clique
  // rien. Refus auto au timeout.
  const CONSENT_TIMEOUT_MS = 30_000;
  return new Promise((resolve) => {
    let resolved = false;
    const timer = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      resolve({ granted: false, reason: "consent_timeout" });
    }, CONSENT_TIMEOUT_MS);
    chrome.runtime.sendMessage(
      { kind: "consent.request", payload: msg },
      (response) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError || !response) {
          resolve({ granted: false, reason: "no_sidepanel" });
          return;
        }
        if (response.decision === "allow_1h") {
          consentMemory.set(key, Date.now() + 60 * 60 * 1000);
          resolve({ granted: true, source: "1h" });
        } else if (response.decision === "allow_once") {
          resolve({ granted: true, source: "once" });
        } else {
          resolve({ granted: false, reason: "denied" });
        }
      },
    );
  });
}

async function findOrFocusTab(siteDomain) {
  const tabs = await chrome.tabs.query({});
  const match = tabs.find((t) => {
    if (!t.url) return false;
    try {
      const u = new URL(t.url);
      return u.hostname === siteDomain || u.hostname.endsWith("." + siteDomain);
    } catch {
      return false;
    }
  });
  if (match) {
    await chrome.tabs.update(match.id, { active: true });
    return match;
  }
  return null;
}

async function executeOnTab(tabId, action, params) {
  // Inject content.js + appel via chrome.scripting.executeScript
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
  // Le content script écoute chrome.runtime.onMessage ; on envoie le call.
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { kind: "dom.call", action, params }, (response) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!response) return reject(new Error("no response from content script"));
      if (!response.ok) return reject(new Error(response.error || "content error"));
      resolve(response.data);
    });
  });
}

// ============================================================
// Listeners
// ============================================================

chrome.runtime.onInstalled.addListener(() => {
  console.log("[boby] extension installed");
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onStartup.addListener(() => {
  ensureWebSocket();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.kind === "pair") {
    startAuthFlow(msg.scopes || ["extension:control"])
      .then((scope) => sendResponse({ ok: true, scope }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // async
  }
  if (msg.kind === "status") {
    loadTokens().then((tokens) => {
      sendResponse({
        ok: true,
        paired: !!tokens,
        // ws_state legacy : 1 = connected (SSE actif), -1 = not connected.
        ws_state: sseAbortController && !sseAbortController.signal.aborted ? 1 : -1,
        expires_at: tokens?.expires_at,
        scope: tokens?.scope,
      });
    });
    return true;
  }
  if (msg.kind === "unpair") {
    revokeTokens()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  return false;
});

// Bootstrap : si déjà paired, ouvrir WS
loadTokens().then((tokens) => {
  if (tokens) ensureWebSocket();
});
