// « Crée-moi un site », « fais-moi un logiciel de facturation » : une demande de fabrication. Dans « boby choisit »,
// une seule IA construit (celle qui a un atelier) au lieu que chacune livre sa version de son côté.
// Détection par mots, sans accents ni casse : la phrase vient souvent tapée vite (« creer un site internet »).

const MAKE = "(?:cre+(?:e|er|ez|es)?|fai[st]|faire|fabrique[rz]?|construi[st]?|construire|developpe[rz]?|code[rz]?|programme[rz]?|genere[rz]?|realise[rz]?|monte[rz]?|concoi[st]|dessine[rz]?|imagine[rz]?|monte[rz]?|build|make|create|draw)";
const THING = "(?:site|page web|page d'accueil|landing|application|appli|app|logiciel|outil|programme|jeu|script|tableau de bord|dashboard|formulaire|calculatrice|maquette|logo|image|dessin|illustration|affiche|icone|banniere|flyer|video|animation|gif|pdf|tableur|excel|devis|facture|cv|presentation)";
const BUILD = new RegExp(`(?<![a-z])${MAKE}(?![a-z])[^.?!]{0,60}?(?<![a-z])${THING}(?![a-z])`);
/** « Comment créer un site ? », « explique-moi… » : une question sur le sujet, pas une commande. */
const ABOUT = /^(?:comment|pourquoi|explique|qu'est-ce|c'est quoi|quel(?:le)?s? |combien|how |what |why )/;

export function wantsBuild(text: string): boolean {
  const t = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[’`]/g, "'").trim();
  return t.length <= 2000 && !ABOUT.test(t) && BUILD.test(t);
}

const CHANGE = /(?<![a-z])(?:ajoute[rz]?|met(?:s|tre|tez)?|change[rz]?|modifie[rz]?|enleve[rz]?|retire[rz]?|supprime[rz]?|remplace[rz]?|agrandi[rs]?|reduis(?:ez)?|rend(?:s|re|ez)?|deplace[rz]?|ameliore[rz]?|augmente[rz]?|diminue[rz]?|centre[rz]?|renomme[rz]?|refai[st]|refaire|recommence[rz]?|continue[rz]?|termine[rz]?|complete[rz]?|add|change|remove|update|make it)(?![a-z])/;

/** Suite d'une fabrication (« mets-le en vert », « ajoute un bouton ») : seule la demande de modification revient à l'IA qui a livré ; une question ordinaire va à tout le monde. */
export function wantsChange(text: string): boolean {
  const t = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[’`]/g, "'").trim();
  return t.length <= 2000 && !ABOUT.test(t) && CHANGE.test(t);
}

/** Qui construit dans « boby choisit » : l'IA qui a livré pour une modification, une IA d'atelier pour une fabrication, personne sinon. */
export function chooseBuilder<P extends { id: string; supportsAtelier?: boolean }>(participants: P[], lastMaker: string | undefined, text: string): P | undefined {
  return (wantsChange(text) ? participants.find((p) => p.id === lastMaker) : undefined)
    ?? (wantsBuild(text) ? participants.find((p) => p.supportsAtelier) ?? participants[0] : undefined);
}
