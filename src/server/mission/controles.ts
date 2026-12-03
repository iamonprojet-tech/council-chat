// Contrôles automatiques d'un projet livré : sans IA et sans jamais exécuter le code de la page.
// Constats certains seulement (fichier absent, lien cassé…), jamais de goût : au moindre doute, aucun constat.
import { posix } from "node:path";
import vm from "node:vm";
import type { MissionFinding } from "./types.ts";

export interface ControleOptions {
  /** Libellés de boutons promis par les critères du plan (« Envoyer », « Appeler ») : absents de la page = constat. */
  boutons?: string[];
}

const MAX_FINDINGS = 20;
const IMG = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|bmp)$/i;
const EXTERNAL = /^(?:https?:)?\/\//i;
/** Types de script classiques : modules, JSON et modèles ne sont pas compilés. */
const JS_TYPES = /^(?:|(?:text|application)\/(?:x-)?(?:javascript|ecmascript)|text\/jscript)$/i;
/** Au-delà, un fichier n'est pas analysé (aucun constat) : les contrôles ne doivent jamais geler le serveur. */
const MAX_FILE = 200_000;
const MAX_TOTAL = 3_000_000;
const FIELD_TAGS = ["input", "select", "textarea"];
const NOT_FIELD = ["hidden", "submit", "image", "button", "reset"];

const text = (b: Buffer): string => b.toString("utf8");
const unaccent = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Texte sans balises, par indexOf (linéaire, même sur du HTML piégé). */
function strip(s: string): string {
  let out = ""; let at = 0;
  for (let a = s.indexOf("<"); a >= 0; a = s.indexOf("<", at)) {
    const b = s.indexOf(">", a);
    if (b < 0) break;
    out += `${s.slice(at, a)} `; at = b + 1;
  }
  return (out + s.slice(at)).replace(/\s+/g, " ").trim();
}
const cut = (s: string): string => (s.length > 80 ? `${s.slice(0, 77)}…` : s);

/** Position du « > » qui ferme la balise ouvrante lue depuis `from` (un « > » entre guillemets n'en fait pas partie) ; -1 s'il n'y en a pas. */
function tagEnd(s: string, from: number): number {
  let quote = "";
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (quote) { if (c === quote) quote = ""; } else if (c === '"' || c === "'") quote = c; else if (c === ">") return j;
  }
  return -1;
}

/** Balises ouvrantes lues d'un seul passage (linéaire) ; à la première jamais fermée, on s'arrête : aucun constat plutôt qu'un balayage sans fin. */
function* tags(s: string): Generator<{ index: number; end: number; name: string; attrs: string }> {
  const name = /[a-z][a-z0-9-]*/iy;
  for (let i = s.indexOf("<"); i >= 0; i = s.indexOf("<", i + 1)) {
    name.lastIndex = i + 1;
    const n = name.exec(s);
    if (!n) continue;
    const j = tagEnd(s, name.lastIndex);
    if (j < 0) return;
    yield { index: i, end: j + 1, name: n[0], attrs: s.slice(name.lastIndex, j) };
    i = j;
  }
}

interface El { index: number; gt: number; end: number; attrs: string; inner: string }
/** `<nom …>…</nom>` repérés d'un seul passage (linéaire). Sans `>` ni fermeture, rien de plus n'est lu : aucun balayage répété. */
function elements(s: string, nom: string): El[] {
  const open = new RegExp(`<${nom}\\b`, "ig"); const close = new RegExp(`</${nom}\\s*>`, "ig");
  const out: El[] = [];
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const gt = tagEnd(s, open.lastIndex);
    if (gt < 0) break;
    close.lastIndex = gt + 1;
    const c = close.exec(s);
    if (!c) break;
    out.push({ index: m.index, gt, end: close.lastIndex, attrs: s.slice(open.lastIndex, gt), inner: s.slice(gt + 1, c.index) });
    open.lastIndex = close.lastIndex;
  }
  return out;
}
/** Remplace chaque `<nom …>…</nom>` par `f(élément)`. */
function rewrite(s: string, nom: string, f: (e: El) => string): string {
  let out = ""; let at = 0;
  for (const e of elements(s, nom)) { out += s.slice(at, e.index) + f(e); at = e.end; }
  return out + s.slice(at);
}
/** Remplace chaque passage « ouvrant … fermant » par `f(passage)` (indexOf, linéaire) ; sans fermant, le reste est gardé tel quel. */
function spans(s: string, open: string, close: string, f: (span: string) => string): string {
  let out = ""; let at = 0;
  for (let a = s.indexOf(open); a >= 0; a = s.indexOf(open, at)) {
    const b = s.indexOf(close, a + open.length);
    if (b < 0) break;
    out += s.slice(at, a) + f(s.slice(a, b + close.length)); at = b + close.length;
  }
  return out + s.slice(at);
}

/** Références nommées lues : les cinq de base et le Latin-1 (« &eacute; » → « é »), rangé dans l'ordre des codes 160 à 255. */
const NOMMEES = new Map<string, string>([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
  ..."nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
    .split(" ").map((n, i): [string, string] => [n, String.fromCharCode(160 + i)])]);
/** Valeur d'attribut telle que le navigateur la lit. Une référence nommée inconnue reste telle quelle : son « & » fait renoncer à juger le chemin ou l'ancre. */
const decode = (v: string): string => v.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z][a-z0-9]{0,31}));?/gi, (m, d?: string, h?: string, n?: string) => {
  if (n) return m.endsWith(";") ? NOMMEES.get(n) ?? m : m;
  const c = d ? Number(d) : parseInt(h!, 16);
  if (c >= 0x80 && c <= 0x9f) return m; // le navigateur les lit par la table Windows-1252 (« &#146; » → « ’ »), pas lue ici : on ne juge pas
  return c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : "\uFFFD"; // comme le navigateur : caractère de remplacement
});

function attrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

interface Page { path: string; html: string; markup: string; styles: string[]; scripts: Array<{ a: Record<string, string>; body: string; line: number }> }

/** Page lue sans commentaires ; `markup` n'a plus le contenu des scripts, styles et modèles (que des balises à lire). */
function parsePage(path: string, raw: string): Page {
  const html = spans(raw, "<!--", "-->", (c) => c.replace(/[^\n]/g, ""));
  const scripts: Page["scripts"] = [];
  let line = 0; let from = 0; // lignes comptées d'une balise à la suivante : un seul passage sur la page
  for (const e of elements(html, "script")) {
    for (let k = html.indexOf("\n", from); k >= 0 && k < e.gt; k = html.indexOf("\n", k + 1)) line++;
    from = Math.max(from, e.gt);
    scripts.push({ a: attrs(e.attrs), body: e.inner, line });
  }
  const styles = elements(html, "style").map((e) => e.inner);
  const markup = rewrite(rewrite(rewrite(html, "script", (e) => `<script${e.attrs}></script>`), "style", () => ""), "template", () => "");
  return { path, html, markup, styles, scripts };
}

/** Contenu de <body> (jusqu'à </body> ou la fin), null s'il n'y en a pas. */
function bodyOf(markup: string): string | null {
  const open = /<body\b/i.exec(markup);
  const gt = open ? markup.indexOf(">", open.index + open[0].length) : -1;
  if (gt < 0) return null;
  const close = /<\/body\s*>/i.exec(markup.slice(gt + 1));
  return markup.slice(gt + 1, close ? gt + 1 + close.index : undefined);
}

/** Adresses citées par url(…) et @import dans du CSS, lues par balayage borné (500 caractères) : aucun retour arrière, donc aucun piège de durée. */
function cssUrls(css: string): string[] {
  const out: string[] = [];
  const blancs = (i: number): number => { while (i < css.length && /\s/.test(css[i]!)) i++; return i; };
  const re = /url\(|@import/gi;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const imp = m[0][0] === "@"; const debut = m.index + m[0].length;
    const i = blancs(debut);
    if (imp && i === debut) continue; // « @import » sans espace avant l'adresse : pas une instruction
    const q = css[i]; const guillemet = q === "'" || q === '"';
    if (imp && !guillemet) continue;
    const fenetre = css.slice(guillemet ? i + 1 : i, i + 501);
    const fin = fenetre.indexOf(guillemet ? q! : ")");
    if (fin < 0 || fenetre.slice(0, fin).includes("\n")) continue;
    const ref = guillemet ? fenetre.slice(0, fin) : fenetre.slice(0, fin).trimEnd();
    if (!imp && guillemet && css[blancs(i + 1 + fin + 1)] !== ")") continue;
    out.push(ref);
  }
  return out;
}

/** Projet gardé (chemins relatifs avec « / ») → constats certains, au plus 20. */
export function controler(files: ReadonlyMap<string, Buffer>, opts: ControleOptions = {}): MissionFinding[] {
  const found: MissionFinding[] = [];
  const add = (kind: MissionFinding["kind"], file: string | undefined, message: string): void => { found.push(file ? { kind, file, message } : { kind, message }); };

  /** Chemin du projet visé par une référence locale ; null si on ne peut rien affirmer (réseau, ancre, modèle, hors projet). */
  const target = (from: string, ref: string): string | null => {
    const r = ref.trim();
    if (!r || /^(?:[a-z][a-z0-9+.-]*:|[/#?])/i.test(r) || /[{}$<>`]/.test(r)) return null;
    const path = r.split(/[?#]/)[0];
    if (!path || path.endsWith("/") || path.includes("&")) return null; // « & » : référence de caractère non lue, on ne sait pas quel fichier est visé
    try {
      const p = posix.normalize(posix.join(posix.dirname(from), decodeURIComponent(path)));
      return p === ".." || p.startsWith("../") ? null : p;
    } catch { return null; }
  };
  /** Ressource d'une page ou d'une feuille de style : venue d'Internet ou absente du projet. */
  const use = (from: string, ref: string | undefined, what: string, kind?: MissionFinding["kind"]): void => {
    if (!ref) return;
    if (EXTERNAL.test(ref.trim())) { add("autre", from, `${from} charge ${cut(ref.trim())} depuis Internet : la page ne marchera pas sans connexion.`); return; }
    const t = target(from, ref);
    if (t && !files.has(t)) add(kind ?? (IMG.test(t) ? "image_absente" : "fichier_absent"), from, `${from} utilise ${what} ${t}, qui n'existe pas.`);
  };
  const cssRefs = (css: string, from: string): void => { for (const ref of cssUrls(spans(css, "/*", "*/", () => ""))) use(from, ref, "le fichier"); };

  // Fichiers : page d'accueil et fichiers vides.
  if (files.size > 0 && !files.has("index.html")) add("fichier_absent", "index.html", "Le projet n'a pas de page d'accueil : index.html est absent.");
  const pages: Page[] = [];
  const scriptTexts: string[] = []; // tous les scripts du projet : en ligne et fichiers .js
  let analysed = 0; let nonLu = false; // nonLu : une page ou un script trop gros n'a pas été lu, il peut créer des boutons ou envoyer le formulaire
  // Toute lecture d'un fichier passe ici : mêmes limites pour les pages, les feuilles et les scripts relus ensuite. null = trop gros, jamais lu.
  const lus = new Map<string, string | null>();
  const lire = (path: string): string | null => {
    if (lus.has(path)) return lus.get(path)!;
    const buf = files.get(path); let t: string | null = null;
    if (buf && buf.length <= MAX_FILE && (analysed += buf.length) <= MAX_TOTAL) t = text(buf);
    lus.set(path, t); return t;
  };
  for (const path of files.keys()) {
    if (!/\.(?:html?|css|js)$/i.test(path)) continue;
    const code = lire(path);
    if (code === null) { nonLu ||= !/\.css$/i.test(path); continue; } // trop gros pour être lu sans geler : aucun constat
    if (!code.trim()) { add("fichier_vide", path, `Le fichier ${path} est vide.`); continue; }
    if (/\.html?$/i.test(path)) pages.push(parsePage(path, code));
    else if (/\.css$/i.test(path)) cssRefs(code, path);
    else scriptTexts.push(code);
  }

  const compiled = new Set<string>();
  const compile = (code: string, file: string, lineOffset: number): void => {
    try { new vm.Script(code, { filename: file, lineOffset }); } catch (e) {
      if (!(e instanceof SyntaxError)) return;
      const line = new RegExp(`${escRe(file)}:(\\d+)`).exec(e.stack ?? "")?.[1];
      add("script_invalide", file, `Un script de ${file} a une erreur${line ? ` à la ligne ${line}` : ""} : une faute d'écriture l'empêche de se lancer, il ne marchera pas.`);
    }
  };

  for (const p of pages) scriptTexts.push(...p.scripts.map((s) => s.body));
  const submitByScript = nonLu || scriptTexts.some((t) => /requestSubmit|\.submit\s*\(/.test(t));
  for (const page of pages) {
    const { path, markup } = page;
    let cites: Set<string> | true | null = null; // true : un script local trop gros n'a pas été lu, on ne peut rien affirmer
    const quoted = (name: string): boolean => {
      // Lu une seule fois par page, en un passage : mille ancres absentes ne relisent pas mille fois la page.
      // Chaque script local une seule fois : mille balises vers le même fichier ne multiplient pas le texte.
      if (cites === null) {
        const locaux = [...new Set(page.scripts.map((s) => s.a.src && target(path, s.a.src)))].map((t) => (t && files.has(t) ? lire(t) : ""));
        cites = locaux.includes(null) ? true : new Set((`${page.html}\n${locaux.join("\n")}`).split(/["'`]/).slice(1, -1).filter((x) => x.length <= 200).map((x) => x.toLowerCase()));
      }
      return cites === true || cites.has(name.toLowerCase());
    };
    const noBase = !/<base\b/i.test(markup); // une balise <base> change tous les chemins : on ne juge plus
    let formAttr = false; let roleButton = false;

    // Ancres : un id ou un name lu sur les balises (guillemets ou non) ; à défaut, les textes cités (un script peut les fabriquer).
    const ancres = new Set<string>();
    for (const m of tags(markup)) { const a = attrs(m.attrs); if (a.id) ancres.add(a.id); if (a.name) ancres.add(a.name); }
    const ancresDouteuses = [...ancres].some((x) => x.includes("&")); // un nom à référence non lue peut être celui que vise un lien

    for (const m of tags(markup)) {
      const tag = m.name.toLowerCase(); const a = attrs(m.attrs);
      if (a.style) cssRefs(a.style, path);
      if ((tag === "button" || tag === "input") && "form" in a) formAttr = true;
      if (a.role === "button") roleButton = true;
      if (tag === "a" && a.href !== undefined && noBase) {
        const label = strip(markup.slice(m.end, m.end + 400).split(/<\/a\s*>/i)[0]) || a["aria-label"] || a.href;
        const nom = `« ${cut(label)} » de ${path}`;
        if (a.href.startsWith("#")) {
          let name = "";
          try { name = decodeURIComponent(a.href.slice(1).replace(/%(?![0-9a-f]{2})/gi, "%25")); } catch { /* adresse mal encodée (« #caf%E9 ») : on ne juge pas ce lien */ }
          if (name && name !== "top" && !/^[!/]/.test(name) && !name.includes("&") && !ancresDouteuses && !ancres.has(name) && !quoted(name)) add("lien_casse", path, `Le lien ${nom} mène à #${name}, mais rien dans la page ne porte ce nom.`);
        } else if (!EXTERNAL.test(a.href)) {
          const t = /\.[a-z0-9]+$/i.test(a.href.split(/[?#]/)[0]) ? target(path, a.href) : null; // sans extension : adresse « propre » possible
          if (t && !files.has(t)) add("lien_casse", path, `Le lien ${nom} mène à ${t}, qui n'existe pas.`);
        }
      } else if (tag === "img" || tag === "source") {
        if (tag === "img" && noBase) use(path, a.src, "l'image", "image_absente");
        if (a.srcset && !a.srcset.includes("data:") && (noBase || EXTERNAL.test(a.srcset))) for (const c of a.srcset.split(",")) use(path, c.trim().split(/\s+/)[0], "l'image", "image_absente");
      } else if (tag === "link" && a.href && noBase) {
        const rel = (a.rel ?? "").toLowerCase();
        if (/\bstylesheet\b/.test(rel)) use(path, a.href, "la feuille de style", "fichier_absent");
        else if (/\bicon\b/.test(rel)) use(path, a.href, "l'icône", "image_absente");
      } else if (tag === "script" && a.src && noBase) use(path, a.src, "le script", "fichier_absent");
      else if (tag === "iframe" && a.src && EXTERNAL.test(a.src)) use(path, a.src, "le cadre");
    }
    for (const css of page.styles) cssRefs(css, path);

    // Scripts : compilés seulement, jamais lancés.
    for (const s of page.scripts) {
      if (!JS_TYPES.test((s.a.type ?? "").trim())) continue;
      if (s.a.src !== undefined) {
        const t = s.a.src && target(path, s.a.src);
        if (t && files.has(t) && !compiled.has(t)) { compiled.add(t); const code = lire(t); if (code !== null) compile(code, t, 0); } // trop gros : pas compilé
      } else if (s.body.trim()) compile(s.body, path, s.line);
    }

    // Formulaires : au moins deux champs et aucun moyen d'envoi, ni bouton géré par un script.
    for (const f of elements(markup, "form")) {
      const tg = [...tags(f.inner)].map((t) => ({ tag: t.name.toLowerCase(), type: (attrs(t.attrs).type ?? "").toLowerCase() }));
      const fields = tg.filter((t) => FIELD_TAGS.includes(t.tag) && !NOT_FIELD.includes(t.type)).length;
      const sends = tg.some((t) => (t.tag === "button" && t.type !== "button" && t.type !== "reset") || (t.tag === "input" && (t.type === "submit" || t.type === "image")));
      const scripted = tg.some((t) => (t.tag === "button" || t.tag === "input") && t.type === "button");
      if (fields >= 2 && !sends && !scripted && !formAttr && !roleButton && !submitByScript) add("formulaire_sans_envoi", path, `Un formulaire de ${path} n'a aucun bouton pour l'envoyer.`);
    }

    // Page sans rien à voir : seulement sans script, un script pouvant remplir la page.
    const body = rewrite(bodyOf(markup) ?? rewrite(markup, "head", () => ""), "script", () => "");
    const sansScript = !page.scripts.some((s) => s.a.src || s.body.trim());
    const rien = !/<(?:img|svg|canvas|video|audio|iframe|input|button|select|textarea|object|embed|picture|table)\b/i.test(body) && !strip(body).replace(/&nbsp;|&#160;/gi, "").trim();
    if (sansScript && rien) add("page_vide", path, `La page ${path} est vide : rien ne s'affiche.`);
  }

  // Boutons promis par le plan : cherchés dans le texte des boutons et liens (y compris ceux qu'un script fabrique).
  if (pages.length && !nonLu) {
    const label = (inner: string): string => {
      let out = ""; let at = 0; // le texte d'une image (alt) compte comme libellé
      for (const t of tags(inner)) if (t.name.toLowerCase() === "img") { out += `${inner.slice(at, t.index)} ${attrs(t.attrs).alt ?? ""} `; at = t.end; }
      return strip(out + inner.slice(at));
    };
    const hay = unaccent(pages.map((p) => [...elements(p.html, "button"), ...elements(p.html, "a")].map((e) => label(e.inner)).concat([...p.html.matchAll(/\b(?:value|aria-label)\s*=\s*(["'])(.{0,300}?)\1/gi)].map((m) => m[2])).join("\n")).join("\n"));
    const scripts = unaccent(scriptTexts.join("\n")); const fabrique = /button|createElement|innerHTML/i.test(scriptTexts.join("\n"));
    for (const label of opts.boutons ?? []) {
      const n = unaccent(label);
      if (n && !hay.includes(n) && !(fabrique && scripts.includes(n))) add("autre", undefined, `Le bouton « ${label.trim()} » promis n'apparaît nulle part dans les pages du projet.`);
    }
  }

  const seen = new Set<string>();
  return found.filter((f) => { const k = `${f.kind}|${f.file}|${f.message}`; return !seen.has(k) && !!seen.add(k); }).slice(0, MAX_FINDINGS);
}
