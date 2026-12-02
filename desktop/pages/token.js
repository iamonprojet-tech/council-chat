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
  if (go.disabled) return;
  go.disabled = true;
  err.hidden = true;
  const value = t.value;
  t.value = "";
  t.disabled = true;
  try {
    const refusal = await window.bobyDesktop.submitToken(value);
    if (refusal) {
      err.textContent = String(refusal);
      err.hidden = false;
    }
  } catch {
    err.textContent = "Connexion interrompue. Saisissez de nouveau votre clé pour réessayer.";
    err.hidden = false;
  } finally {
    t.disabled = false;
    go.disabled = false;
    if (!err.hidden) t.focus();
  }
});
t.focus();
