// PR-V100 Module 2 — Service worker MV3 boby-bridge.
//
// Rôles :
//   1. OAuth client (PKCE S256) avec boby Authorization Server
//   2. Persistance tokens dans chrome.storage.local (chiffrement Web Crypto)
//   3. SSE vers https://myboby.org/api/extension/sse via offscreen document
//   4. Dispatch des commandes boby → content.js sur tab approprié
//   5. Aggregation des consentements (via side panel) et envoi des réponses
//
// Sécurité :
//   - Token jamais loggé en clair (logs masqués)
//   - SSE auto-reconnect avec backoff exp hors service worker MV3
//   - Tokens refresh auto avant expiration (5 min de marge)
//   - Bibi peut révoquer depuis le side panel → DELETE token + close SSE

const BOBY_BASE_URL = "https://myboby.org";
// PR-V100 — Pivot SSE : Cloudflare Tunnel + HTTP/2 ne route pas le WS
// upgrade (404 en HTTP/2, 101 en HTTP/1.1 seulement). On utilise un
// long-poll text/event-stream qui passe nativement via CF. Sens unique
// server → extension via SSE ; replies extension via POST /response.
//
// MV3 : un fetch() streaming dans le service worker ne le garde pas vivant.
// Le SSE tourne donc dans offscreen.html -> offscreen-sse-worker.js, et le
// service worker reste un orchestrateur réveillable par messages/alarms.
const SSE_URL = "https://myboby.org/api/extension/sse";
const RESPONSE_URL = "https://myboby.org/api/extension/response";
const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
const STORAGE_KEY_CLIENT = "boby_oauth_client";
const STORAGE_KEY_TOKENS = "boby_oauth_tokens";
const STORAGE_KEY_PENDING_AUTH = "boby_pending_auth";
const ACCESS_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min avant expiration
const SSE_KEEPALIVE_ALARM = "boby.sse.keepalive";
const SSE_RETRY_ALARM = "boby.sse.retry";
const SSE_RECONNECT_MAX_MS = 60_000;
const SSE_ALARM_PERIOD_MINUTES = 0.5; // Chrome 120+ : minimum 30s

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
  await ensureWebSocket();
  return tokens.scope;
}

async function refreshTokensIfNeeded(forceRefresh = false) {
  const tokens = await loadTokens();
  if (!tokens) return null;
  if (!forceRefresh && Date.now() < tokens.expires_at - ACCESS_TOKEN_REFRESH_MARGIN_MS) {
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
    await stopOffscreenSse("refresh_failed");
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
  if (tokens) {
    try {
      await fetch(`${BOBY_BASE_URL}/api/oauth/extension/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: tokens.refresh_token }),
      });
    } catch (e) {
      console.error("[boby] revoke API failed:", e.message);
    }
  }
  await clearTokens();
  await stopOffscreenSse("unpair");
}

// ============================================================
// SSE vers boby (canal server → extension) - via Offscreen Document
// ============================================================

let lastAccessTokenUsed = null;
let offscreenCreating = null;
let sseReconnectMs = 1000;
let sseManualStop = false;
let sseState = {
  connected: false,
  phase: "idle",
  lastEventAt: null,
  lastCloseAt: null,
  lastError: null,
};

async function hasOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if ("getContexts" in chrome.runtime) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  const matchedClients = await clients.matchAll();
  return matchedClients.some((client) => client.url === offscreenUrl);
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }
  offscreenCreating = chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: ["WORKERS"],
    justification: "Run the boby SSE stream in an extension worker while the MV3 service worker sleeps.",
  });
  try {
    await offscreenCreating;
    console.log("[boby] offscreen document created");
  } finally {
    offscreenCreating = null;
  }
}

async function sendToOffscreen(message) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ ...message, target: "offscreen" });
}

async function getOffscreenSseStatus() {
  if (!(await hasOffscreenDocument())) return { connected: false, phase: "closed" };
  try {
    const response = await chrome.runtime.sendMessage({
      target: "offscreen",
      kind: "sse.status",
    });
    if (response?.ok) return response.state;
  } catch (e) {
    console.error("[boby] offscreen status failed:", e.message);
  }
  return sseState;
}

async function stopOffscreenSse(reason) {
  sseManualStop = true;
  await chrome.alarms.clear(SSE_KEEPALIVE_ALARM);
  await chrome.alarms.clear(SSE_RETRY_ALARM);
  if (await hasOffscreenDocument()) {
    try {
      await chrome.runtime.sendMessage({
        target: "offscreen",
        kind: "sse.disconnect",
        reason,
      });
    } catch {
      // Le document peut déjà être en train de disparaître.
    }
    await chrome.offscreen.closeDocument().catch((e) => {
      console.error("[boby] offscreen close failed:", e.message);
    });
  }
  sseState = {
    connected: false,
    phase: "stopped",
    lastEventAt: sseState.lastEventAt,
    lastCloseAt: Date.now(),
    lastError: reason,
  };
  lastAccessTokenUsed = null;
}

// Fonction legacy pour compatibilité avec le reste du code de background.js
async function ensureWebSocket() {
  const tokens = await refreshTokensIfNeeded();
  if (!tokens) {
    console.log("[boby] no tokens, SSE not opened");
    return;
  }
  sseManualStop = false;
  lastAccessTokenUsed = tokens.access_token;
  await sendToOffscreen({
    kind: "sse.connect",
    url: SSE_URL,
    token: tokens.access_token,
    expires_at: tokens.expires_at,
    refresh_margin_ms: ACCESS_TOKEN_REFRESH_MARGIN_MS,
  });
  await chrome.alarms.create(SSE_KEEPALIVE_ALARM, {
    periodInMinutes: SSE_ALARM_PERIOD_MINUTES,
  });
  sseReconnectMs = 1000;
}

async function sendWS(payload) {
  // Envoi via POST (le sens ext → server). Nom gardé pour minimiser diff.
  let tokens = await refreshTokensIfNeeded();
  if (!tokens) return;
  lastAccessTokenUsed = tokens.access_token;
  try {
    let resp = await fetch(RESPONSE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify(payload),
    });
    if (resp.status === 401) {
      tokens = await refreshTokensIfNeeded(true);
      if (!tokens) return;
      lastAccessTokenUsed = tokens.access_token;
      resp = await fetch(RESPONSE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tokens.access_token}`,
        },
        body: JSON.stringify(payload),
      });
    }
    if (!resp.ok) {
      console.error(`[boby] response POST HTTP ${resp.status}`);
    }
  } catch (e) {
    console.error("[boby] response POST error:", e.message);
  }
}

async function refreshOffscreenToken(forceRefresh) {
  const tokens = await refreshTokensIfNeeded(forceRefresh);
  if (!tokens) return null;
  await ensureWebSocket();
  return tokens;
}

function scheduleSseRetry(reason) {
  if (sseManualStop) return;
  const delayMs = Math.min(sseReconnectMs, SSE_RECONNECT_MAX_MS);
  console.warn(`[boby] scheduling SSE retry after ${delayMs}ms: ${reason}`);
  setTimeout(() => {
    ensureWebSocket().catch((e) => console.error("[boby] SSE retry failed:", e.message));
  }, delayMs);
  chrome.alarms
    .create(SSE_RETRY_ALARM, {
      delayInMinutes: Math.max(SSE_ALARM_PERIOD_MINUTES, delayMs / 60_000),
    })
    .catch((e) => console.error("[boby] retry alarm failed:", e.message));
  sseReconnectMs = Math.min(sseReconnectMs * 2, SSE_RECONNECT_MAX_MS);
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
    // Différencier les causes pour debug user-facing :
    // - "denied" : user a cliqué Refuser dans le side panel
    // - "host_permission_denied" : user a refusé le popup Chrome host
    // - "consent_timeout" : 30s sans réponse côté side panel
    // - "no_sidepanel" : side panel pas ouvert quand boby a poussé
    const errorMap = {
      denied: "user clicked Refuser in side panel",
      host_permission_denied: "user refused Chrome host_permission popup",
      consent_timeout: "consent popup timeout 5min (side panel inattentif)",
      no_sidepanel: "side panel not open — open it via icon click",
    };
    const reason = consent.reason || "denied";
    const detail = errorMap[reason] || reason;
    sendWS({ id: msg.id, ok: false, error: `${reason}: ${detail}` });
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

// PR-V101.7 — Pending consents indexés par msg.id pour permettre :
//  1. Pull asynchrone par le side panel quand il s'ouvre APRÈS la demande
//     (sinon "no_sidepanel" foirait dès que le panel n'était pas déjà ouvert).
//  2. Live push parallèle (consent.request via sendMessage) qui reste utile
//     si le panel est déjà ouvert au moment où boby pousse.
//  3. Résolution via consent.answer côté side panel (unifie le code path
//     qu'on soit en pull ou en push live).
const pendingConsents = new Map(); // id → { msg, finish }

async function requestConsent(msg) {
  const key = `${msg.site}:${msg.action}`;
  const cached = consentMemory.get(key);
  if (cached && cached > Date.now()) {
    return { granted: true, source: "cached" };
  }
  const CONSENT_TIMEOUT_MS = 5 * 60 * 1000;
  // Badge + notification + tentative sidePanel.open : signal "consent attend"
  // sans user gesture garanti. Le side panel s'ouvrira sur clic icône
  // (openPanelOnActionClick: true), et fera consent.pull à son chargement.
  try {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#ef4444" });
  } catch (e) {
    console.warn("[boby] badge set failed:", e?.message ?? e);
  }
  try {
    chrome.notifications.create("boby-consent-" + msg.id, {
      type: "basic",
      iconUrl: "icons/icon-128.png",
      title: "boby — consentement requis",
      message: `${msg.action} sur ${msg.site}`,
      priority: 2,
      requireInteraction: true,
    });
  } catch (e) {
    console.warn("[boby] notification create failed:", e?.message ?? e);
  }
  try {
    const win = await chrome.windows.getCurrent({ populate: false });
    if (win?.id != null) {
      await chrome.sidePanel.open({ windowId: win.id });
    }
  } catch (e) {
    console.warn("[boby] sidePanel.open auto failed:", e?.message ?? e);
  }
  const cleanupConsentSignals = () => {
    try { chrome.action.setBadgeText({ text: "" }); } catch {}
    try { chrome.notifications.clear("boby-consent-" + msg.id); } catch {}
  };
  return new Promise((resolve) => {
    let resolved = false;
    const finish = (result) => {
      if (resolved) return;
      resolved = true;
      pendingConsents.delete(msg.id);
      cleanupConsentSignals();
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ granted: false, reason: "consent_timeout" }),
      CONSENT_TIMEOUT_MS,
    );
    pendingConsents.set(msg.id, {
      msg,
      finish: (decision, extraReason) => {
        if (decision === "allow_1h") {
          consentMemory.set(key, Date.now() + 60 * 60 * 1000);
          finish({ granted: true, source: "1h" });
        } else if (decision === "allow_once") {
          finish({ granted: true, source: "once" });
        } else {
          finish({ granted: false, reason: extraReason || "denied" });
        }
      },
    });
    // Push live best-effort — utile si le panel est déjà ouvert. On ignore
    // chrome.runtime.lastError (= panel fermé) : le panel pullera à l'ouverture.
    try {
      chrome.runtime.sendMessage({ kind: "consent.request", payload: msg }, () => {
        void chrome.runtime.lastError;
      });
    } catch (e) {
      console.warn("[boby] sendMessage consent.request failed:", e?.message ?? e);
    }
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

async function ensureSseAlarm() {
  const tokens = await loadTokens();
  if (!tokens) {
    await chrome.alarms.clear(SSE_KEEPALIVE_ALARM);
    return;
  }
  await chrome.alarms.create(SSE_KEEPALIVE_ALARM, {
    periodInMinutes: SSE_ALARM_PERIOD_MINUTES,
  });
}

chrome.runtime.onInstalled.addListener(() => {
  console.log("[boby] extension installed");
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  ensureSseAlarm().catch((e) => console.error("[boby] alarm setup failed:", e.message));
});

chrome.runtime.onStartup.addListener(() => {
  ensureWebSocket().catch((e) => {
    console.error("[boby] startup SSE failed:", e.message);
    scheduleSseRetry("startup_failed");
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SSE_KEEPALIVE_ALARM || alarm.name === SSE_RETRY_ALARM) {
    ensureWebSocket().catch((e) => {
      console.error(`[boby] ${alarm.name} failed:`, e.message);
      scheduleSseRetry(alarm.name);
    });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.source === "offscreen") {
    if (msg.kind === "offscreen.sse.message") {
      handleBobyCommand(msg.payload).catch((e) => {
        console.error("[boby] command dispatch failed:", e.message);
        if (msg.payload?.id) sendWS({ id: msg.payload.id, ok: false, error: e.message });
      });
      sendResponse({ ok: true });
      return false;
    }
    if (msg.kind === "offscreen.sse.state") {
      sseState = { ...sseState, ...msg.state };
      if (sseState.connected) sseReconnectMs = 1000;
      sendResponse({ ok: true });
      return false;
    }
    if (msg.kind === "offscreen.sse.refresh_needed") {
      refreshOffscreenToken(false)
        .then((tokens) => sendResponse({ ok: !!tokens }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.kind === "offscreen.sse.auth_error") {
      refreshOffscreenToken(true)
        .then((tokens) => {
          if (!tokens) return sendResponse({ ok: false, error: "refresh_failed" });
          sendResponse({ ok: true });
        })
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.kind === "offscreen.sse.retry_exhausted") {
      scheduleSseRetry(msg.reason || "offscreen_retry_exhausted");
      sendResponse({ ok: true });
      return false;
    }
  }

  if (msg.kind === "pair") {
    startAuthFlow(msg.scopes || ["extension:control"])
      .then((scope) => sendResponse({ ok: true, scope }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // async
  }
  if (msg.kind === "status") {
    Promise.all([loadTokens(), getOffscreenSseStatus()])
      .then(([tokens, offscreenStatus]) => {
        sendResponse({
          ok: true,
          paired: !!tokens,
          // ws_state legacy : 1 = connected (SSE actif), -1 = not connected.
          ws_state: offscreenStatus?.connected ? 1 : -1,
          sse_state: offscreenStatus,
          expires_at: tokens?.expires_at,
          scope: tokens?.scope,
        });
      })
      .catch((e) => {
        sendResponse({ ok: false, error: e.message });
      });
    return true;
  }
  if (msg.kind === "unpair") {
    revokeTokens()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  // PR-V101.7 — pull des consents en attente quand le side panel s'ouvre.
  if (msg.kind === "consent.pull") {
    const pending = [];
    for (const [id, entry] of pendingConsents) {
      pending.push({ id, ...entry.msg });
    }
    sendResponse({ ok: true, pending });
    return false;
  }
  // PR-V101.7 — réponse user transmise par le side panel après clic.
  // Remplace l'ancien sendResponse-on-consent.request : unifie pull et push.
  if (msg.kind === "consent.answer") {
    const { id, decision, reason } = msg;
    const entry = pendingConsents.get(id);
    if (entry) {
      entry.finish(decision, reason);
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, error: "no such pending consent" });
    }
    return false;
  }

  return false;
});

// Bootstrap : si déjà paired, ouvrir WS
loadTokens().then((tokens) => {
  if (tokens) {
    ensureWebSocket().catch((e) => {
      console.error("[boby] bootstrap SSE failed:", e.message);
      scheduleSseRetry("bootstrap_failed");
    });
  }
});
