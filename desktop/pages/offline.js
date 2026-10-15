// Page d'état de la fenêtre boby : démarrage (squelette) ou injoignable (cause et reprise).
// Les actions sont des liens boby://app/do/… que l'app intercepte ; la page n'a aucune API.
const p = new URLSearchParams(location.search);
const local = p.get("cible") === "local";
const etat = p.get("etat") === "demarrage" ? "demarrage" : "injoignable";
document.getElementById(etat).hidden = false;
document.getElementById("cause").textContent = local
  ? "Le serveur boby de ce Mac s'est arrêté plusieurs fois de suite. Le journal dit pourquoi."
  : "myboby.org est injoignable. Vérifiez la connexion à Internet de ce Mac.";
document.getElementById("log").hidden = !local;
document.addEventListener("keydown", (e) => {
  // Entrée = Réessayer, sauf si une autre action a le focus (elle s'active alors elle-même).
  if (e.key === "Enter" && etat === "injoignable" && document.activeElement === document.body) location.href = "boby://app/do/retry";
});
