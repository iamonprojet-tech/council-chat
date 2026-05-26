// Dedicated Worker owning the long-lived SSE fetch.
// No chrome.* API here: messages go through offscreen.js.

const RECONNECT_MAX_MS = 60_000;

let controller = null;
let current = null;
let reconnectTimer = null;
let refreshTimer = null;
let reconnectMs = 1000;
let manualStop = true;
let runSeq = 0;
let state = {
  connected: false,
  phase: "idle",
  lastEventAt: null,
  lastCloseAt: null,
  lastError: null,
};

function postState(patch) {
  state = { ...state, ...patch };
  self.postMessage({
    type: "state",
    state,
  });
}

function clearTimer(timer) {
  if (timer) clearTimeout(timer);
}

function clearReconnectTimer() {
  clearTimer(reconnectTimer);
  reconnectTimer = null;
}

function clearRefreshTimer() {
  clearTimer(refreshTimer);
  refreshTimer = null;
}

function scheduleRefresh() {
  clearRefreshTimer();
  if (!current?.expiresAt) return;
  const refreshMarginMs = current.refreshMarginMs || 5 * 60 * 1000;
  const delayMs = Math.max(1000, current.expiresAt - Date.now() - refreshMarginMs);
  refreshTimer = setTimeout(() => {
    self.postMessage({ type: "refresh_needed", reason: "access_token_expiring" });
  }, delayMs);
}

function abortCurrent() {
  if (controller && !controller.signal.aborted) controller.abort();
  controller = null;
}

function scheduleReconnect(reason) {
  if (manualStop || !current) return;
  clearReconnectTimer();
  const delayMs = reconnectMs;
  postState({
    connected: false,
    phase: "retry_wait",
    lastCloseAt: Date.now(),
    lastError: reason,
    retryInMs: delayMs,
  });
  reconnectTimer = setTimeout(() => {
    startStream().catch((e) => {
      scheduleReconnect(e.message || "reconnect_failed");
    });
  }, delayMs);
  reconnectMs = Math.min(reconnectMs * 2, RECONNECT_MAX_MS);
}

function parseSseChunk(buffer, chunk) {
  buffer += chunk;
  const events = buffer.split(/\r?\n\r?\n/);
  return { events: events.slice(0, -1), buffer: events.at(-1) ?? "" };
}

function parseSseEvent(raw) {
  const dataLines = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;
    if (!line.startsWith("data:")) continue;
    dataLines.push(line.slice(5).replace(/^ /, ""));
  }
  if (dataLines.length === 0) return null;
  return JSON.parse(dataLines.join("\n"));
}

async function startStream() {
  if (!current || manualStop) return;

  clearReconnectTimer();
  abortCurrent();

  const runId = ++runSeq;
  controller = new AbortController();
  postState({ connected: false, phase: "connecting", lastError: null });

  try {
    const resp = await fetch(`${current.url}?token=${encodeURIComponent(current.token)}`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal: controller.signal,
    });

    if (!resp.ok) {
      postState({
        connected: false,
        phase: "closed",
        lastCloseAt: Date.now(),
        lastError: `SSE HTTP ${resp.status}`,
        status: resp.status,
      });
      if (resp.status === 401 || resp.status === 403) {
        self.postMessage({
          type: "auth_error",
          status: resp.status,
          reason: `SSE HTTP ${resp.status}`,
        });
        return;
      }
      throw new Error(`SSE HTTP ${resp.status}`);
    }

    reconnectMs = 1000;
    postState({ connected: true, phase: "connected", lastError: null });

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const parsed = parseSseChunk(buffer, decoder.decode(value, { stream: true }));
      buffer = parsed.buffer;
      for (const rawEvent of parsed.events) {
        try {
          const payload = parseSseEvent(rawEvent);
          if (payload) self.postMessage({ type: "message", payload });
        } catch (e) {
          postState({
            connected: true,
            phase: "connected",
            lastError: `SSE parse error: ${e.message}`,
          });
        }
      }
    }

    if (runId !== runSeq || manualStop) return;
    postState({
      connected: false,
      phase: "closed",
      lastCloseAt: Date.now(),
      lastError: "stream_ended",
    });
    scheduleReconnect("stream_ended");
  } catch (e) {
    if (runId !== runSeq || manualStop || e.name === "AbortError") return;
    postState({
      connected: false,
      phase: "error",
      lastCloseAt: Date.now(),
      lastError: e.message || String(e),
    });
    scheduleReconnect(e.message || "stream_error");
  }
}

function connect({ url, token, expires_at: expiresAt, refresh_margin_ms: refreshMarginMs }) {
  if (!url || !token) {
    postState({ connected: false, phase: "missing_config", lastError: "missing_url_or_token" });
    return;
  }

  const sameConnection =
    current?.url === url &&
    current?.token === token &&
    !manualStop &&
    controller &&
    !controller.signal.aborted;

  current = { url, token, expiresAt, refreshMarginMs };
  manualStop = false;
  scheduleRefresh();

  if (sameConnection) return;
  startStream().catch((e) => scheduleReconnect(e.message || "connect_failed"));
}

function disconnect(reason) {
  manualStop = true;
  current = null;
  clearReconnectTimer();
  clearRefreshTimer();
  abortCurrent();
  postState({
    connected: false,
    phase: "stopped",
    lastCloseAt: Date.now(),
    lastError: reason || "disconnect",
  });
}

self.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type === "connect") {
    connect(msg);
    return;
  }
  if (msg.type === "disconnect") {
    disconnect(msg.reason);
    return;
  }
  if (msg.type === "refresh_failed") {
    postState({
      connected: false,
      phase: "refresh_failed",
      lastError: msg.error || "refresh_failed",
    });
    return;
  }
  if (msg.type === "refresh_ack") {
    postState({ phase: current ? "connected" : "idle", lastError: null });
  }
};

postState({ phase: "ready" });
