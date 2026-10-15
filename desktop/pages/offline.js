// Page d'état de la fenêtre boby : démarrage du serveur local, ou boby injoignable.
// « Réessayer » recharge la cible ; seule son origine est autorisée par la fenêtre.
const p = new URLSearchParams(location.search);
document.getElementById(p.get("etat") === "demarrage" ? "demarrage" : "injoignable").hidden = false;
for (const el of document.querySelectorAll(".cible")) el.textContent = p.get("cible") ?? "boby";
const url = p.get("url");
if (url) document.getElementById("retry").href = url;
