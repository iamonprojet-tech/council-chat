// Entrée canonique de l'espace Projets.
//
// L'ancien dashboard mélangeait prototypes, templates et boutons sans action.
// On réutilise désormais le ProjectWorkspace réellement relié au backend :
// dépôt Git, diff, patches, revue multi-IA, commandes autorisées et mémoire.
export { ProjectWorkspace as ProjectDashboard } from "./cockpit/ProjectWorkspace.tsx";
