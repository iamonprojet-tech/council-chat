// Offscreen document MV3.
// Seul chrome.runtime est disponible ici ; le fetch SSE tourne donc dans un
// Dedicated Worker et ce document relaie les messages vers background.js.

let worker = null;
let lastState = {
  connected: false,
  phase: "booting",
  lastEventAt: null,
  lastCloseAt: null,
  lastError: null,
};

function sendToBackground(message, callback) {
  try {
    chrome.runtime.sendMessage({ source: "offscreen", ...message }, (response) => {
      // Lire lastError évite les erreurs non gérées si le SW dort/redémarre.
      const err = chrome.runtime.lastError;
      if (err) {
        console.warn("[boby:offscreen] background message failed:", err.message);
      }
      if (callback) callback(response, err);
    });
  } catch (e) {
    console.warn("[boby:offscreen] sendToBackground failed:", e.message);
    if (callback) callback(null, e);
  }
}

function ensureWorker() {
  if (worker) return worker;

  worker = new Worker("offscreen-sse-worker.js");
  worker.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === "state") {
      lastState = { ...lastState, ...msg.state };
      sendToBackground({ kind: "offscreen.sse.state", state: lastState });
      return;
    }
    if (msg.type === "message") {
      lastState = { ...lastState, lastEventAt: Date.now() };
      sendToBackground({ kind: "offscreen.sse.message", payload: msg.payload });
      return;
    }
    if (msg.type === "refresh_needed") {
      sendToBackground(
        { kind: "offscreen.sse.refresh_needed", reason: msg.reason },
        (response) => {
          worker?.postMessage({
            type: response?.ok ? "refresh_ack" : "refresh_failed",
            error: response?.error,
          });
        },
      );
      return;
    }
    if (msg.type === "auth_error") {
      sendToBackground(
        { kind: "offscreen.sse.auth_error", status: msg.status, reason: msg.reason },
        (response) => {
          worker?.postMessage({
            type: response?.ok ? "refresh_ack" : "refresh_failed",
            error: response?.error,
          });
        },
      );
      return;
    }
    if (msg.type === "retry_exhausted") {
      sendToBackground({ kind: "offscreen.sse.retry_exhausted", reason: msg.reason });
    }
  };

  worker.onerror = (event) => {
    lastState = {
      ...lastState,
      connected: false,
      phase: "worker_error",
      lastCloseAt: Date.now(),
      lastError: event.message || "worker_error",
    };
    sendToBackground({ kind: "offscreen.sse.state", state: lastState });
    worker?.terminate();
    worker = null;
  };

  return worker;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return false;

  if (msg.kind === "sse.connect") {
    ensureWorker().postMessage({
      type: "connect",
      url: msg.url,
      token: msg.token,
      expires_at: msg.expires_at,
      refresh_margin_ms: msg.refresh_margin_ms,
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.kind === "sse.disconnect") {
    worker?.postMessage({ type: "disconnect", reason: msg.reason || "disconnect" });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.kind === "sse.status") {
    sendResponse({ ok: true, state: lastState });
    return false;
  }

  return false;
});

ensureWorker();
