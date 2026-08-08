// Point d'entrée stable de Boby Workspace.
//
// App conserve provisoirement l'état applicatif et les flux temps réel, mais
// les anciens sélecteurs d'interface ne sont plus des routes publiques. Ils
// restent dans le code uniquement pour permettre une suppression progressive
// après les canaris, sans maintenir plusieurs produits visibles.
import { App } from "./App.tsx";

function removeLegacyUiFlags(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of ["v3", "classroom", "ui"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) {
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }
}

removeLegacyUiFlags();

export function WorkspaceApp(): React.ReactElement {
  return <App />;
}
