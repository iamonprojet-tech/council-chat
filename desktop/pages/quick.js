// Nouvelle demande, de n'importe quelle app : Entrée envoie, Échap ferme. Le texte n'est
// effacé qu'une fois la demande partie ; en cas d'échec il reste là, avec Réessayer.
const api = window.bobyDesktop;
const $ = (id) => document.getElementById(id);
const q = $("q");
let sending = false;
let sent = false;

function show(state) {
  $("foot").classList.toggle("done", state !== "idle");
  $("ok").hidden = state !== "ok";
  $("err").hidden = state !== "err";
  $("sending").hidden = state !== "sending";
}

async function loadTeam() {
  const r = await api.quickInfo().catch(() => null);
  const team = $("team");
  if (!r) return (team.textContent = "boby n'est pas joignable pour l'instant.");
  team.textContent = r.ready.length === 0
    ? "Aucune IA prête : connectez-en une dans boby."
    : `Prêtes à répondre : ${r.ready.join(", ")}`;
}

$("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (sent) return api.quickOpen();
  const text = q.value.trim();
  if (!text || sending) return;
  sending = true;
  show("sending");
  const result = await api.quickSubmit(text).catch(() => "echec");
  sending = false;
  if (result === "echec") return show("err");
  // À confirmer : la fenêtre boby est passée devant, la demande y attend.
  // Le champ n'est vidé que s'il contient encore la demande partie (rien de tapé entre-temps).
  const same = q.value.trim() === text;
  if (result === "a-confirmer") { if (same) q.value = ""; return show("idle"); }
  // Entrée vaut « Ouvrir » tant que rien d'autre n'est tapé.
  sent = same;
  if (same) q.value = "";
  q.placeholder = "Une autre demande ?";
  show("ok");
});
$("open").addEventListener("click", () => api.quickOpen());
$("open-err").addEventListener("click", () => api.quickOpen());
q.addEventListener("input", () => {
  if (sent) { sent = false; show("idle"); }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") api.quickClose();
});
// Chaque apparition : champ prêt, état remis à zéro, équipe relue.
window.addEventListener("focus", () => {
  if (!sending && sent) { sent = false; show("idle"); q.placeholder = "Votre demande, en une phrase"; }
  q.focus();
  q.select();
  void loadTeam();
});
q.focus();
void loadTeam();
