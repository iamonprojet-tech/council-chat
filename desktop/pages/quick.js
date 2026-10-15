// Entrée : la demande part dans la fenêtre boby ; Échap : fermer.
// Le texte n'est effacé qu'une fois la demande partie : en cas d'échec il reste là.
const q = document.getElementById("q");
const err = document.getElementById("err");
let sending = false;
document.getElementById("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = q.value.trim();
  if (!text || sending) return;
  sending = true;
  err.hidden = true;
  const sent = await window.bobyDesktop.quickSubmit(text).catch(() => false);
  sending = false;
  if (sent) q.value = "";
  else err.hidden = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") window.bobyDesktop.quickClose();
});
window.addEventListener("focus", () => q.focus());
q.focus();
