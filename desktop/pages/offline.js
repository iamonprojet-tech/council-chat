// « Réessayer » recharge la cible ; seule son origine est autorisée par la fenêtre.
const p = new URLSearchParams(location.search);
document.getElementById("cible").textContent = p.get("cible") ?? "boby";
const url = p.get("url");
if (url) document.getElementById("retry").href = url;
