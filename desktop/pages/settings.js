// Réglages de l'app : chaque changement part tout de suite au processus principal, qui le
// vérifie, l'applique et répond ; la page n'affiche que ce qu'il a accepté.
const api = window.bobyDesktop;
const $ = (id) => document.getElementById(id);
// État → pastille (§2.3), phrase, action. « wait » = attend votre décision : toujours avec une action.
const CAGE = {
  "demarree": ["ok", "Prête : les tâches s'exécutent à l'écart de vos fichiers.", null],
  "arretee": ["off", "En pause : elle démarre avec boby.", null],
  "a-terminer": ["wait", "Presque prête : la préparation n'est pas allée au bout.", "Terminer"],
  "a-preparer": ["wait", "À préparer une fois (quelques minutes, environ 4 Go). Sans elle, boby n'exécute aucun code.", "Préparer"],
  "autre-dossier": ["wait", "Préparée pour une autre installation de boby. Elle sera recréée pour celle-ci.", "Refaire"],
  "sans-lima": ["wait", "Il manque un composant gratuit à ce Mac pour l'espace isolé.", "Installer", true],
  "sans-docker": ["wait", "Il manque un composant gratuit à ce Mac pour l'espace isolé.", "Installer", true],
  "installation": ["busy", "Installation en cours, quelques minutes.", null],
  "echec-installation": ["danger", "L'installation n'a pas abouti. Le journal (menu Aide) dit pourquoi.", "Réessayer", true],
  "preparation": ["busy", "Préparation en cours, boby redémarrera tout seul.", null],
  "echec": ["danger", "La préparation n'a pas abouti. Le journal (menu Aide) dit pourquoi.", "Réessayer"],
};
let state;
const targets = [...document.querySelectorAll("[data-target]")];

function render() {
  for (const button of targets) {
    const selected = button.dataset.target === state.target;
    button.setAttribute("aria-checked", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  $("shortcut").textContent = state.shortcutLabel;
  $("shortcut-reset").hidden = state.shortcutIsDefault;
  $("notifications").checked = state.notifications;
  $("login").checked = state.openAtLogin;
  $("cage-group").hidden = state.target !== "local";
  const [dot, text, action, install] = CAGE[state.cage] ?? CAGE["a-preparer"];
  $("cage-action").dataset.install = install ? "1" : "";
  $("cage-dot").dataset.state = dot;
  $("cage-text").textContent = text;
  $("cage-action").hidden = !action;
  $("cage-action").textContent = action ?? "";
  if (state.shortcutError) showError(state.shortcutError);
}

function showError(msg) {
  $("shortcut-msg").textContent = msg;
  $("shortcut-err").hidden = !msg;
}

async function load() {
  const next = await api.settings();
  // Une installation ou une préparation en cours garde son état jusqu'à sa réponse.
  state = state && ["installation", "preparation"].includes(state.cage) ? { ...next, cage: state.cage } : next;
  render();
}

for (const [index, button] of targets.entries()) {
  button.addEventListener("click", async () => { state = await api.setTarget(button.dataset.target); render(); });
  button.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = targets[(index + step + targets.length) % targets.length];
    next.focus();
    next.click();
  });
}
$("notifications").addEventListener("change", async (e) => { state = await api.setNotifications(e.target.checked); render(); });
$("login").addEventListener("change", async (e) => { state = await api.setOpenAtLogin(e.target.checked); render(); });
$("cage-action").addEventListener("click", async () => {
  const install = $("cage-action").dataset.install === "1";
  state = { ...state, cage: install ? "installation" : "preparation" };
  render();
  state = await (install ? api.installTools() : api.prepareCage());
  render();
});

// Enregistrement du raccourci : la touche physique (code) et les modificateurs ; Échap annule.
const btn = $("shortcut");
let recording = false;
btn.addEventListener("click", () => {
  recording = !recording;
  btn.setAttribute("aria-pressed", String(recording));
  btn.textContent = recording ? "Tapez le raccourci…" : state.shortcutLabel;
  showError("");
});
btn.addEventListener("keydown", async (e) => {
  if (!recording) return;
  e.preventDefault();
  // Échap annule l'enregistrement sans fermer la fenêtre.
  if (e.key === "Escape") { e.stopPropagation(); return btn.click(); }
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
  const layout = await navigator.keyboard?.getLayoutMap?.().catch(() => null);
  const r = await api.setShortcut({ code: e.code, layoutKey: layout?.get(e.code), ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey });
  recording = false;
  btn.setAttribute("aria-pressed", "false");
  state = r.settings;
  render();
  showError(r.error ?? "");
});
btn.addEventListener("blur", () => { if (recording) btn.click(); });
$("shortcut-reset").addEventListener("click", async () => {
  const r = await api.setShortcut(null);
  state = r.settings;
  render();
  showError(r.error ?? "");
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !recording) window.close(); });
window.addEventListener("focus", () => void load());
void load();
