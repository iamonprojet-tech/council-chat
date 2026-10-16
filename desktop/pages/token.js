// Saisie unique du jeton d'accès (mode en ligne). Il part directement au processus principal,
// jamais dans une page de boby ; le champ est vidé dès l'envoi.
const f = document.getElementById("f");
const t = document.getElementById("t");
const err = document.getElementById("err");
const go = document.getElementById("go");
void window.bobyDesktop.tokenInfo().then((m) => {
  if (!m) return;
  const info = document.getElementById("info");
  info.textContent = m;
  info.hidden = false;
});
f.addEventListener("submit", async (e) => {
  e.preventDefault();
  go.disabled = true;
  err.hidden = true;
  const r = await window.bobyDesktop.submitToken(t.value);
  t.value = "";
  go.disabled = false;
  if (r) {
    err.textContent = String(r);
    err.hidden = false;
    t.focus();
  }
});
t.focus();
