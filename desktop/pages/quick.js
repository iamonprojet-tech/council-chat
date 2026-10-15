// Nouvelle demande, de n'importe quelle app : Entrée envoie, Échap ferme. Le texte n'est
// effacé qu'une fois la demande reçue par boby ; sinon il reste là, avec Réessayer ou Vérifier.
const api = window.bobyDesktop;
const $ = (id) => document.getElementById(id);
const q = $("q");
let sending = false;
let sent = false;
// Textes partis mais pas encore reçus par boby : Entrée vérifie celui que contient le champ
// (blancs autour ignorés) au lieu de le renvoyer ; un autre essai n'en oublie aucun (pas de doublon).
const pendingTexts = new Set();
const ERR = {
  echec: "Non envoyée : boby ne répond pas. Votre texte est gardé.",
  refusee: "Non envoyée : boby ne l'a pas prise. Raison dans sa fenêtre.",
  perdue: "Non envoyée : boby a été rechargé avant de la recevoir.",
};

function show(state) {
  $("foot").classList.toggle("done", state !== "idle");
  $("ok").hidden = state !== "ok";
  $("err").hidden = state !== "err";
  $("sending").hidden = state !== "sending";
  $("pending").hidden = state !== "pending";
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
  const checking = pendingTexts.has(text);
  const result = await (checking ? api.quickCheck(text) : api.quickSubmit(text)).catch(() => "echec");
  sending = false;
  // Vérification tranchée (reçue, refusée, perdue) : plus en attente.
  if (result === "en-attente") pendingTexts.add(text);
  else if (checking) pendingTexts.delete(text);
  if (result === "en-attente") return show(q.value.trim() === text ? "pending" : "idle");
  if (result in ERR) {
    $("err-text").textContent = ERR[result];
    return show("err");
  }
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
$("open-pending").addEventListener("click", () => api.quickOpen());
q.addEventListener("input", () => {
  if (sent) { sent = false; show("idle"); }
  if (pendingTexts.size) show(pendingTexts.has(q.value.trim()) ? "pending" : "idle");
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
