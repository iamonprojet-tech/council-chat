// Compatibilité d'import pendant la migration de l'interface.
// Le composant canonique vit désormais dans components/workspace.
export {
  WorkspaceComposer as Composer,
  type WorkspaceComposerProps as ComposerProps,
} from "./workspace/WorkspaceComposer.tsx";
