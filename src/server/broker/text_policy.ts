// Spec 025 §7.3, décision Q9 : filtre complémentaire des textes proposés. Contenus cachés, ressources chargées, URL
// dangereuses et secrets reconnus refusés ; liens (domaine réel), mentions et références en alerte. Il ne prétend pas
// empêcher toute exfiltration (un secret sans motif connu passe) : la garantie reste l'aperçu brut intégral.
import { redact } from "../redact.ts";
import type { TextFinding } from "./kinds/types.ts";

const HIDDEN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]|&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;
const HTML = /<(?:!|\?|\/?[A-Za-z][A-Za-z0-9-]*(?=[\s/>]|$))/;
const CONFUSABLE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\uFF01-\uFF5E\u{1D400}-\u{1D7FF}]/u;
const DOMAIN = /(?:[a-z0-9-]+\.)+[a-z]{2,}/gi;

export function checkText(text: string): TextFinding[] {
  const out = new Map<string, TextFinding>();
  const add = (level: TextFinding["level"], code: string, detail?: string): void => {
    out.set(`${level} ${code} ${detail ?? ""}`, detail === undefined ? { level, code } : { level, code, detail });
  };
  if ([...text].length > 8_000 || Buffer.byteLength(text, "utf8") > 32 * 1024) return [{ level: "refus", code: "taille" }]; // avant toute expression
  if ([...text].length > 2_000) add("alerte", "long");
  // Chaque règle passe sur le texte brut et sur le texte aux échappements Markdown retirés (`\:` rendu `:`, `\@` rendu `@`).
  for (const t of new Set([text, text.replace(/\\([!-/:-@[-`{-~])/g, "$1")])) scan(t, add);
  return [...out.values()];
}

function scan(text: string, add: (level: TextFinding["level"], code: string, detail?: string) => void): void {
  if (redact(text).hits > 0) add("refus", "secret");
  if (HIDDEN.test(text)) add("refus", "cache");
  if (HTML.test(text)) add("refus", "html");
  if (text.includes("![")) add("refus", "image"); // images en ligne ou par référence : le proxy de GitHub les charge
  if (/^\s*\//m.test(text)) add("refus", "commande_bot"); // §7.3, M15 : aucune ligne lue comme commande de bot en v1
  if (/(?:^|[^A-Za-z0-9./@-])www\./i.test(text) || /(?<![\w.+-])[\w.+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/.test(text)) add("refus", "url"); // liens http, mailto

  const link = (target: string, label: string | null): void => { // lien_trompeur : texte du lien ≠ domaine réel
    if (target.startsWith("#")) return; // ancre dans la page
    const host = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::\d{1,5})?(?:[/?#]|[)>\].,;:!'"*_~]*$)/i.exec(target)?.[1].toLowerCase();
    if (host === undefined) return add("refus", "url"); // autre schéma, relatif, identifiants, échappement : destination incertaine
    for (const s of ((label ?? "").match(DOMAIN) ?? []).map((d) => d.toLowerCase())) {
      if (host !== s && !host.endsWith(`.${s}`)) add("alerte", "lien_trompeur", `${host} (texte : ${s})`);
    }
  };
  const defs = new Map<string, string>();
  // Sur-ensemble volontaire du Markdown : définitions n'importe où (citations, listes) et toute destination `](`.
  for (const m of text.matchAll(/\[([^\]]+)\]:\s*<?([^\s>]*)/g)) { defs.set(m[1].toLowerCase(), m[2]); link(m[2], null); }
  for (const m of text.matchAll(/\]\(\s*<?([^\s)>]*)/g)) link(m[1], null);
  for (const m of text.matchAll(/\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?([^\s)>]*)/g)) link(m[2], m[1]); // libellé à crochets imbriqués
  for (const m of text.matchAll(/\[([^\]]+)\](?:\[([^\]]*)\]|(?![[(:]))/g)) { // [texte][réf], [texte][] et [réf]
    const target = defs.get((m[2] || m[1]).toLowerCase());
    if (target !== undefined) link(target, m[1]);
  }
  for (const m of text.matchAll(/<([a-z][a-z0-9+.-]*:[^\s<>]*)>|\b[a-z][a-z0-9+.-]*:\/\/[^\s<>()\]]*/gi)) link(m[1] ?? m[0], null);
  // Toute autorité après `https://`, quelle que soit la lecture du Markdown : pas d'`@` (identifiants), un hôte nu, puis
  // seulement de la ponctuation fermante ou un caractère interdit dans un hôte (`]`, `[`, `:`…) qui invaliderait l'URL ;
  // sinon le rendu peut viser un autre hôte que celui affiché, donc refus.
  for (const m of text.matchAll(/https:\/\/([^\s/?#\\]*)/gi)) {
    const host = m[1].includes("@") ? null : /^([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::\d{1,5})?[).,;!'"*_~]*(?:$|[[\]<>^|:])/i.exec(m[1]);
    if (host === null) add("refus", "url");
    else add("alerte", "lien", host[1].toLowerCase());
    if (host?.[1].split(".").some((part) => /^xn--/i.test(part))) add("alerte", "confusable");
  }
  for (const m of text.matchAll(/(?:^|[^\w`@/.-])@([A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9_.-]+)?)/g)) add("alerte", "mention", `@${m[1]}`);
  for (const m of text.matchAll(/(?:^|[^\w/.-])([A-Za-z0-9-]+\/[A-Za-z0-9._-]+#\d+)/g)) add("alerte", "reference_externe", m[1]);
  if (CONFUSABLE.test(text)) add("alerte", "confusable");
}
