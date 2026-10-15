// Lien direct vers un espace (app Mac, notifications) : `?nav=inbox` ouvre « À valider »,
// `?nav=new` une nouvelle demande. Le paramètre est retiré de l'adresse une fois lu, pour
// qu'un rechargement ne recrée pas de demande.

export type NavLink = "inbox" | "new";

/** Lien lu dans `href` et adresse sans lui ; `null` si l'adresse n'en porte pas (ou un inconnu). */
export function takeNavLink(href: string): { link: NavLink; rest: string } | null {
  const url = new URL(href);
  const nav = url.searchParams.get("nav");
  if (nav !== "inbox" && nav !== "new") return null;
  url.searchParams.delete("nav");
  return { link: nav, rest: `${url.pathname}${url.search}${url.hash}` };
}
