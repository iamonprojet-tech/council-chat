// Point d'entrée stable de Boby Workspace.
//
// L'état applicatif et les flux temps réel restent centralisés dans App pendant
// la migration. Le shell, le compositeur, les projets et les réglages actifs
// sont désormais les composants Workspace ; les anciennes interfaces restent
// hors du point d'entrée et peuvent être supprimées progressivement après les
// canaris de production.
export { App as WorkspaceApp } from "./App.tsx";
