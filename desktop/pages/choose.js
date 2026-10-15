// Choix de la cible : la liste vient du processus principal (target.ts).
const HINTS = {
  online: "Le boby hébergé, le même que sur votre téléphone.",
  local: "Le serveur boby qui tourne sur cet ordinateur.",
};
void window.bobyDesktop.targets().then((r) => {
  if (!r) return;
  const box = document.getElementById("choices");
  for (const t of r.targets) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "choice";
    if (t.id === r.current) b.setAttribute("aria-current", "true");
    const title = document.createElement("b");
    title.textContent = t.label;
    const hint = document.createElement("span");
    hint.textContent = HINTS[t.id] ?? "";
    b.append(title, hint);
    b.addEventListener("click", () => window.bobyDesktop.choose(t.id));
    box.append(b);
  }
  box.querySelector("button")?.focus();
});
