// PR-V100 Module 2 — Side panel UI : statut pairing, consent popups, log.

const $ = (id) => document.getElementById(id);
const statusDot = $("status-dot");
const pairingCard = $("pairing-card");
const pairedCard = $("paired-card");
const pairedInfo = $("paired-info");
const consentCard = $("consent");
const consentBody = $("consent-body");
const logEl = $("log");

// Audit Codex P2.6 — map des consents en attente (par msg.id) pour gérer
// les commandes concurrentes. Avant : une seule pendingConsent →
// deuxième écrasait la 1ère qui ne résolvait jamais.
const pendingConsents = new Map(); // id → { resolve, msg }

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
      // Audit Codex P2.7 — escape scope/exp pour éviter XSS si le serveur
      // renvoie un scope hostile (ne devrait pas mais defense in depth).
      pairedInfo.innerHTML = `Scope: <code>${escapeHtml(resp.scope || "?")}</code><br>Expire: ${escapeHtml(expIso)}`;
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

// Listener consent live push : background envoie quand le panel est déjà
// ouvert. Sinon (panel fermé au moment du push), background stocke la
// demande dans son pendingConsents et le panel la récupère via consent.pull
// à son ouverture (cf. pullPendingConsents ci-dessous).
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.kind !== "consent.request") return false;
  const p = msg.payload;
  if (!pendingConsents.has(p.id)) {
    pendingConsents.set(p.id, { msg: p });
    renderNextConsent();
  }
  sendResponse({ ok: true }); // ACK immédiat — la décision suit via consent.answer
  return false;
});

// PR-V101.7 — au chargement du side panel, récupérer les consents qui
// auraient été poussés alors qu'il était fermé.
function pullPendingConsents() {
  chrome.runtime.sendMessage({ kind: "consent.pull" }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok) return;
    const list = resp.pending || [];
    let added = false;
    for (const p of list) {
      if (!pendingConsents.has(p.id)) {
        pendingConsents.set(p.id, { msg: p });
        added = true;
      }
    }
    if (added) renderNextConsent();
  });
}

function renderNextConsent() {
  // Affiche la 1ère demande en queue (FIFO via Map insertion order).
  const next = pendingConsents.entries().next();
  if (next.done) {
    consentCard.hidden = true;
    return;
  }
  const [id, entry] = next.value;
  const p = entry.msg;
  consentBody.innerHTML = `
    <p><strong>Site:</strong> <code>${escapeHtml(p.site)}</code></p>
    <p><strong>Action:</strong> <code>${escapeHtml(p.action)}</code></p>
    <p><strong>Raison:</strong> ${escapeHtml(p.reason || "(non précisée)")}</p>
    ${p.params ? `<details><summary>Params</summary><pre>${escapeHtml(JSON.stringify(p.params, null, 2))}</pre></details>` : ""}
    <p style="color:#8a8e95;font-size:11px">${pendingConsents.size > 1 ? `(${pendingConsents.size - 1} autre(s) en attente)` : ""}</p>
  `;
  consentCard.dataset.currentId = id;
  consentCard.hidden = false;
}

function sendAnswer(id, decision, reason) {
  chrome.runtime.sendMessage(
    { kind: "consent.answer", id, decision, reason },
    () => { void chrome.runtime.lastError; },
  );
}

async function answerConsent(decision) {
  const id = consentCard.dataset.currentId;
  if (!id) return;
  const entry = pendingConsents.get(id);
  if (!entry) return;

  // chrome.permissions.request DOIT être appelé depuis un user gesture (ce
  // click). Sinon Chrome rejette avec "Extension manifest must request
  // permission to access this host".
  if (decision === "allow_once" || decision === "allow_1h") {
    const site = entry.msg.site;
    const origin = `https://${site}/*`;
    try {
      const hasPermission = await chrome.permissions.contains({ origins: [origin] });
      if (!hasPermission) {
        const granted = await chrome.permissions.request({ origins: [origin] });
        if (!granted) {
          sendAnswer(id, "deny", "host_permission_denied");
          logEntry(`Host permission refusée pour ${site}`, "err");
          pendingConsents.delete(id);
          delete consentCard.dataset.currentId;
          renderNextConsent();
          return;
        }
        logEntry(`Host permission accordée pour ${site}`, "ok");
      }
    } catch (e) {
      sendAnswer(id, "deny", `permission error: ${e.message}`);
      logEntry(`Erreur permission: ${e.message}`, "err");
      pendingConsents.delete(id);
      delete consentCard.dataset.currentId;
      renderNextConsent();
      return;
    }
  }

  sendAnswer(id, decision);
  logEntry(`Consent → ${decision} (${entry.msg.site}:${entry.msg.action})`,
    decision === "deny" ? "err" : "ok");
  pendingConsents.delete(id);
  delete consentCard.dataset.currentId;
  renderNextConsent();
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
pullPendingConsents();
setInterval(refreshStatus, 5000);
