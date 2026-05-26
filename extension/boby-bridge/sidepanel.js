// PR-V100 Module 2 — Side panel UI : statut pairing, consent popups, log.

const $ = (id) => document.getElementById(id);
const statusDot = $("status-dot");
const pairingCard = $("pairing-card");
const pairedCard = $("paired-card");
const pairedInfo = $("paired-info");
const consentCard = $("consent");
const consentBody = $("consent-body");
const logEl = $("log");

let pendingConsent = null; // { resolve, msg }

function logEntry(text, kind = "info") {
  const div = document.createElement("div");
  div.className = `log-entry ${kind}`;
  const time = new Date().toLocaleTimeString("fr-FR");
  div.textContent = `[${time}] ${text}`;
  logEl.prepend(div);
  while (logEl.children.length > 50) logEl.removeChild(logEl.lastChild);
}

async function refreshStatus() {
  chrome.runtime.sendMessage({ kind: "status" }, (resp) => {
    if (!resp?.ok) {
      statusDot.className = "status-dot err";
      return;
    }
    if (resp.paired) {
      pairingCard.hidden = true;
      pairedCard.hidden = false;
      const expIso = resp.expires_at ? new Date(resp.expires_at).toLocaleString("fr-FR") : "?";
      pairedInfo.innerHTML = `Scope: <code>${resp.scope || "?"}</code><br>Expire: ${expIso}`;
      statusDot.className = resp.ws_state === 1 ? "status-dot live" : "status-dot";
    } else {
      pairingCard.hidden = false;
      pairedCard.hidden = true;
      statusDot.className = "status-dot";
    }
  });
}

$("btn-pair").addEventListener("click", async () => {
  logEntry("Pairing en cours…");
  chrome.runtime.sendMessage(
    { kind: "pair", scopes: ["extension:control"] },
    (resp) => {
      if (resp?.ok) {
        logEntry(`Paired (scope: ${resp.scope})`, "ok");
      } else {
        logEntry(`Pairing échoué: ${resp?.error || "?"}`, "err");
      }
      refreshStatus();
    },
  );
});

$("btn-unpair").addEventListener("click", () => {
  if (!confirm("Révoquer tous les tokens boby et déconnecter ?")) return;
  chrome.runtime.sendMessage({ kind: "unpair" }, (resp) => {
    if (resp?.ok) logEntry("Unpaired", "ok");
    else logEntry(`Unpair fail: ${resp?.error}`, "err");
    refreshStatus();
  });
});

// Listener consent : background.js envoie via chrome.runtime.sendMessage
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.kind !== "consent.request") return false;
  pendingConsent = { resolve: sendResponse, msg: msg.payload };
  const p = msg.payload;
  consentBody.innerHTML = `
    <p><strong>Site:</strong> <code>${escapeHtml(p.site)}</code></p>
    <p><strong>Action:</strong> <code>${escapeHtml(p.action)}</code></p>
    <p><strong>Raison:</strong> ${escapeHtml(p.reason || "(non précisée)")}</p>
    ${p.params ? `<details><summary>Params</summary><pre>${escapeHtml(JSON.stringify(p.params, null, 2))}</pre></details>` : ""}
  `;
  consentCard.hidden = false;
  return true; // async sendResponse
});

function answerConsent(decision) {
  if (!pendingConsent) return;
  pendingConsent.resolve({ decision });
  logEntry(`Consent → ${decision} (${pendingConsent.msg.site}:${pendingConsent.msg.action})`,
    decision === "deny" ? "err" : "ok");
  pendingConsent = null;
  consentCard.hidden = true;
}

$("btn-allow-once").addEventListener("click", () => answerConsent("allow_once"));
$("btn-allow-1h").addEventListener("click", () => answerConsent("allow_1h"));
$("btn-deny").addEventListener("click", () => answerConsent("deny"));

function escapeHtml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({
    "<": "&lt;",
    ">": "&gt;",
    "&": "&amp;",
    "'": "&#39;",
    '"': "&quot;",
  }[c]));
}

// Bootstrap
refreshStatus();
setInterval(refreshStatus, 5000);
