// Premier lancement : où se trouve boby. La liste vient du processus principal (target.ts).
// Flèches pour choisir, Entrée pour continuer.
const TEXT = {
  online: { title: "En ligne", hint: "myboby.org, le même boby que sur votre téléphone", icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9m0-18C9.5 5.6 8.3 8.6 8.3 12s1.2 6.4 3.7 9M3.5 9h17M3.5 15h17" },
  local: { title: "Sur ce Mac", hint: "boby tourne sur cet ordinateur, vos fichiers restent ici", icon: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9H4V6Zm-2 9h20v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-2Z" },
};
const box = document.getElementById("choices");
const go = document.getElementById("go");
let current = null;

function select(id) {
  current = id;
  for (const b of box.children) {
    const on = b.dataset.id === id;
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
    if (on) b.focus();
  }
}

void window.bobyDesktop.targets().then((r) => {
  if (!r) return;
  for (const t of r.targets) {
    const text = TEXT[t.id];
    const b = document.createElement("button");
    b.type = "button";
    b.className = "choice";
    b.setAttribute("role", "radio");
    b.dataset.id = t.id;
    b.innerHTML = `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="${text.icon}"/></svg><span><b></b><span class="meta"></span></span><span class="radio" aria-hidden="true"></span>`;
    b.querySelector("b").textContent = text.title;
    b.querySelector(".meta").textContent = text.hint;
    b.addEventListener("click", () => select(t.id));
    b.addEventListener("dblclick", () => window.bobyDesktop.choose(t.id));
    box.append(b);
  }
  select(r.current ?? r.targets[0].id);
});

go.addEventListener("click", () => current && window.bobyDesktop.choose(current));
document.addEventListener("keydown", (e) => {
  const ids = [...box.children].map((b) => b.dataset.id);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const i = ids.indexOf(current) + (e.key === "ArrowDown" ? 1 : -1);
    select(ids[(i + ids.length) % ids.length]);
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (current) window.bobyDesktop.choose(current);
  }
});
