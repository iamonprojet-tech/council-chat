// PR-V100 Module 2 — Content script injecté sur demande dans le tab cible.
//
// Expose 3 primitives DOM appelables depuis background.js via chrome.tabs.sendMessage :
//   - dom.read({ selector, attribute? }) → texte ou attribut
//   - dom.click({ selector }) → clic synthétique
//   - dom.fill({ selector, value }) → remplit input/textarea avec events React-safe
//
// Sécurité :
//   - Pas d'exec de code arbitraire (eval interdit)
//   - Selectors limités à 500 chars pour éviter ReDoS
//   - Values limitées à 10000 chars pour éviter abus

const MAX_SELECTOR_LEN = 500;
const MAX_VALUE_LEN = 10_000;

function safeQuery(selector) {
  if (typeof selector !== "string" || selector.length > MAX_SELECTOR_LEN) {
    throw new Error("selector invalid (must be string ≤ 500 chars)");
  }
  let el;
  try {
    el = document.querySelector(selector);
  } catch (e) {
    throw new Error(`selector parse error: ${e.message}`);
  }
  if (!el) throw new Error(`selector not found: ${selector}`);
  return el;
}

function domRead({ selector, attribute }) {
  const el = safeQuery(selector);
  if (attribute && typeof attribute === "string") {
    return el.getAttribute(attribute) ?? "";
  }
  // Text content + value pour input/textarea
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value;
  }
  return el.textContent?.trim() ?? "";
}

function domClick({ selector }) {
  const el = safeQuery(selector);
  // Vérifier visibilité minimale (évite cliquer sur element caché par bug)
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    throw new Error(`element not visible: ${selector}`);
  }
  el.click();
  return { clicked: true, selector };
}

function domFill({ selector, value }) {
  if (typeof value !== "string" || value.length > MAX_VALUE_LEN) {
    throw new Error("value invalid (must be string ≤ 10000 chars)");
  }
  const el = safeQuery(selector);
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    // Tenter contenteditable
    if (el.isContentEditable) {
      el.focus();
      document.execCommand("selectAll", false, undefined);
      document.execCommand("insertText", false, value);
      return { filled: true, selector, mode: "contenteditable" };
    }
    throw new Error(`element not fillable (not input/textarea/contenteditable): ${selector}`);
  }
  // Set value via React-safe setter (sinon React ne détecte pas le change)
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  const setter = descriptor?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { filled: true, selector, mode: "input" };
}

// Listener pour les commandes du background.js
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.kind !== "dom.call") return false;
  try {
    let result;
    switch (msg.action) {
      case "dom.read":
        result = domRead(msg.params ?? {});
        break;
      case "dom.click":
        result = domClick(msg.params ?? {});
        break;
      case "dom.fill":
        result = domFill(msg.params ?? {});
        break;
      default:
        sendResponse({ ok: false, error: `unknown action: ${msg.action}` });
        return false;
    }
    sendResponse({ ok: true, data: result });
  } catch (err) {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
  return false; // sync response
});
