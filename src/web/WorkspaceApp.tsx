// Point d'entrée stable de Boby Workspace.
//
// L'état applicatif et les flux temps réel restent centralisés dans App pendant
// la migration. Le shell, le compositeur, les projets et les réglages actifs
// sont désormais les composants Workspace ; les anciennes interfaces restent
// hors du parcours principal et pourront être retirées après les canaris.
export { App as WorkspaceApp } from "./App.tsx";
